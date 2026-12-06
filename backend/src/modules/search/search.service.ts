import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { MeiliSearch } from 'meilisearch';
import { Poem } from '../../database/schemas/poem.schema';

/**
 * 搜索：默认走 MongoDB 三级策略；仅当显式配置 MEILI_HOST/MEILI_KEY 时先试
 * Meilisearch，不可用则降级 MongoDB。
 *
 * 三级策略（MongoDB $text 不对中文分词：contentFlat 去标点后整首诗是一个
 * "词"，$text 只能命中标题整体等于关键词，正文搜索实际失效）：
 *   1) 作者名精确（authorName 索引，毫秒级）——「李白/杜甫」高频查询
 *   2) 名篇池正文/标题正则（hasContent 索引先圈定 4587 首，再正则，30~40ms）
 *      —— 推荐位整句、「静夜思」正文名句全部命中
 *   3) 全库标题 + 作者正则（547ms 级）—— 覆盖非名篇
 *   4) 单字查询走 chars 多键索引（71ms），按 sortNo 优先课本名篇
 * 全程不跑全库正文正则（1.4~2.1s 必超时）。超时与"库里没有"分开标记。
 */
// 冷词空结果短缓存：同一个查不到的词 60 秒内不再重复全库扫描；条目数设上限防内存无界增长
const EMPTY_CACHE_TTL = 60_000;
const EMPTY_CACHE_MAX = 500;

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name);
  private client: MeiliSearch | null = null;
  private emptyCache = new Map<string, { at: number; value: any }>();

  constructor(@InjectModel(Poem.name) private model: Model<Poem>) {
    if (process.env.MEILI_HOST && process.env.MEILI_KEY) {
      this.client = new MeiliSearch({ host: process.env.MEILI_HOST, apiKey: process.env.MEILI_KEY });
    }
  }

  async search(q: string, field: string, page: number, pageSize: number) {
    // 分页参数统一 clamp：service 是唯一真相源，controller 传什么都在这里收敛。
    // 之前的 Number(q.page)||1 让 -1 变 truthy → skip(-40) 触发 500；page_size 无上限可拖库。
    const safePage = Math.min(1000, Math.max(1, Math.floor(Number(page)) || 1));
    const safeSize = Math.min(100, Math.max(1, Math.floor(Number(pageSize)) || 20));
    if (!q || !q.trim()) return { total: 0, page: safePage, pageSize: safeSize, list: [] };
    // 长度上限：截断而非 400，避免超长正则 / 上万元素 $all 拖库，同时不打断前端调用
    const kw = q.trim().slice(0, 50);

    // field: title / content / author，限制只在对应字段里搜
    const meiliField = field === 'title' ? 'title' : field === 'content' ? 'content' : (field === 'author' || field === 'authorName') ? 'authorName' : '';

    if (this.client) {
      try {
        const index = this.client.index('poems');
        const res = await index.search(kw, {
          limit: safeSize,
          offset: (safePage - 1) * safeSize,
          // 索引主键是 id（= sourceId）；必须取回，前端详情跳转依赖它
          attributesToRetrieve: ['id', 'sourceId', 'title', 'authorName', 'dynasty', 'type', 'content'],
          ...(meiliField ? { attributesToSearchOn: [meiliField] } : {}),
        } as any);
        return { total: res.estimatedTotalHits, page: safePage, pageSize: safeSize, list: res.hits };
      } catch (e) {
        this.logger.warn(`Meilisearch 不可用或不支持 field，降级 MongoDB: ${e.message}`);
      }
    }

    // 降级路径的冷词短缓存：命中直接返回，省掉重复扫描；超时结果不缓存（瞬时故障）
    const cacheKey = JSON.stringify([kw, field, safePage, safeSize]);
    const cached = this.emptyCache.get(cacheKey);
    if (cached) {
      if (Date.now() - cached.at < EMPTY_CACHE_TTL) return { ...cached.value, list: [] };
      this.emptyCache.delete(cacheKey);
    }

    // 降级：MongoDB。正则必须转义（authors.service 已有同款写法），
    // 否则用户输入 '.*' 触发全表扫描，'(a+)+' 触发 ReDoS。
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // contentFlat 是去标点后的正文（导入脚本生成），整句搜索要用同一口径才匹配得上。
    const flatKw = kw.replace(/[，。？！、；：""''（）《》\s.,?!;:()<>]/g, '');
    const flatEscaped = flatKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

    // 查询封装：count + find 都在同一 filter 上，maxTimeMS 是护栏。
    // timedOut 让前端能区分「库里没有」和「搜索超时，请重试」。
    const run = async (filter: any, sort: any = { _id: 1 }) => {
      try {
        const [total, list] = await Promise.all([
          this.model.countDocuments(filter).maxTimeMS(2000),
          this.model.find(filter)
            .select('sourceId title authorName dynasty type content hasContent')
            .sort(sort)
            .limit(safeSize)
            .skip((safePage - 1) * safeSize)
            .maxTimeMS(2000)
            .lean(),
        ]);
        return { total, list, timedOut: false };
      } catch (e) {
        this.logger.warn(`MongoDB 搜索超时，返回空结果: ${e.message}`);
        return { total: 0, list: [] as any[], timedOut: true };
      }
    };
    // step3 专用：全库正则无索引，原来 count + find 双扫描全库文档。
    // 只 find 一次，取 offset+size 的带上限窗口；total 用已取条数做下界估算，不再二次扫描。
    const runScan = async (filter: any, sort: any = { _id: 1 }) => {
      try {
        const offset = (safePage - 1) * safeSize;
        const limit = Math.min(offset + safeSize, 300);
        const rows: any[] = await this.model.find(filter)
          .select('sourceId title authorName dynasty type content hasContent')
          .sort(sort)
          .limit(limit)
          .maxTimeMS(2000)
          .lean();
        return { total: rows.length, list: rows.slice(Math.min(offset, limit)), timedOut: false };
      } catch (e) {
        this.logger.warn(`MongoDB 全库搜索超时，返回空结果: ${e.message}`);
        return { total: 0, list: [] as any[], timedOut: true };
      }
    };
    const done = (r: any, match: string) => {
      const result = {
        total: r.total, page: safePage, pageSize: safeSize, list: r.list,
        fallback: true, match, timedOut: r.timedOut,
      };
      // 只缓存「确实没有」的结果；超时归瞬时故障，不能缓存
      if (!result.total && !result.timedOut) {
        if (this.emptyCache.size >= EMPTY_CACHE_MAX) {
          const oldest = this.emptyCache.keys().next().value as string | undefined;
          if (oldest) this.emptyCache.delete(oldest);
        }
        this.emptyCache.set(cacheKey, { at: Date.now(), value: result });
      }
      return result;
    };

    // 1) 作者名精确（authorName 索引，毫秒级）——「李白/杜甫」高频查询占大头
    const byAuthor = await run({ authorName: kw });
    if (byAuthor.total > 0) return done(byAuthor, 'author');

    // field 限定：只搜作者时，精确没中再补一次作者子串（仍是 authorName 索引范围内的小集合）
    if (field === 'author' || field === 'authorName') {
      const r = await run({ authorName: { $regex: escaped } });
      return done(r, 'author-regex');
    }

    // 2) 名篇池正文优先：hasContent 索引先圈定 4587 首，再跑正则。
    // 这一步让 6 支诗签整句、以及《静夜思》「床前明月光」这类正文名句全部命中。
    // 用 hasContent:true 作为等值前缀，MongoDB 走 hasContent_1_sortNo_-1__id_1 的最左前缀。
    if (flatKw.length > 0 && field !== 'title') {
      const famous = await run(
        { hasContent: true, $or: [
          { contentFlat: { $regex: flatEscaped } },
          { title: { $regex: escaped } },
        ] },
        { sortNo: -1, _id: 1 },
      );
      if (famous.total > 0 || famous.timedOut) return done(famous, 'famous');
    }

    // 3) 全库标题 + 作者子串（547ms 级），不再跑全库正文正则（必超时）
    if (field !== 'content') {
      const byTitle = await runScan({ $or: [
        { title: { $regex: escaped } },
        { authorName: { $regex: escaped } },
      ] });
      if (byTitle.total > 0 || byTitle.timedOut) return done(byTitle, 'title');
    }

    // 4) 单字兜底：chars 多键索引（"花"/"月" 这类单字整句库里没有，但含字的有的是），
    // 走 chars_1 索引等值匹配，按 sortNo 优先课本名篇。
    if (Array.from(kw).length === 1) {
      const byChar = await run({ chars: Array.from(kw)[0] }, { sortNo: -1, _id: 1 });
      if (byChar.total > 0) return done(byChar, 'char');
    }

    return done({ total: 0, list: [], timedOut: false }, 'none');
  }
}
