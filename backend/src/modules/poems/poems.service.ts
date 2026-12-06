import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Poem } from '../../database/schemas/poem.schema';
import { Author } from '../../database/schemas/author.schema';
import { Place } from '../../database/schemas/place.schema';
import { PoemPlace } from '../../database/schemas/poem-place.schema';

/**
 * 含字筛选条件——全部走 chars 多键索引：
 *   单字   chars: '月'            实测 count 1.6s→71ms、列表 1.8s→18ms
 *   多字   chars: {$all:[...]}    同时含所有字（"明月"=既含明又含月），避免回退到 contentFlat 正则全表扫描（1.8s）
 * 不再保留正则路径：char 来自用户输入，永远只有"含这些字"一种语义。
 */
function charFilter(char: string): any {
  // 长度上限：截断到 20 个不同字，防止超长 $all 数组拖慢 $or 查询；不打断前端调用
  const cs = Array.from(new Set(Array.from(String(char)))).slice(0, 20);
  if (!cs.length) return {};
  return cs.length === 1 ? { chars: cs[0] } : { chars: { $all: cs } };
}

/**
 * 列表/卡片字段投影：
 * 卡片只显示标题、体裁、朝代·诗人、首句，却曾把译文/赏析/注释/创作背景/source/__v 全下发，
 * 实测 /poems?char=月 20 首 142KB（gzip 37KB）。改为只取卡片所需字段，体积降到 1/8。
 * 注意 content 整段保留：前端卡片 slice 首句、飞花令按字高亮都要用；富字段按需由详情接口给。
 */
const CARD_FIELDS = 'sourceId title authorId authorName dynasty type content sortNo hasContent';

export interface PoemQuery {
  page?: number;
  pageSize?: number;
  dynasty?: string;
  author?: string;
  type?: string;
  char?: string;
  hasContent?: boolean;
  /** random 专用：'famous' 表示只在课本高频名篇池（hasContent:true）内抽取 */
  pool?: string;
  /** random 专用：一次响应同时带全库命中总数，省掉前端额外一次探测请求 */
  withTotal?: boolean;
}

@Injectable()
export class PoemsService {
  /** 飞花令总数缓存：同一令字的全库命中数 60 秒内不会变，避免每次下拉都 count 10 万条（71ms） */
  private totalCache = new Map<string, { at: number; value: number }>();

  constructor(
    @InjectModel(Poem.name) private poemModel: Model<Poem>,
    @InjectModel(Author.name) private authorModel: Model<Author>,
    @InjectModel(Place.name) private placeModel: Model<Place>,
    @InjectModel(PoemPlace.name) private linkModel: Model<PoemPlace>,
  ) {}

  /** 逗号分隔的多值参数：'宋,明' → ['宋','明']；单值也归一为数组 */
  private multi(v?: string): string[] | undefined {
    if (!v) return undefined;
    const arr = String(v).split(',').map((s) => s.trim()).filter(Boolean);
    return arr.length ? arr : undefined;
  }

  /** 朝代/体裁/作者三个筛选统一支持多值：作者兼容姓名与 id 混传 */
  private applyFilters(filter: any, q: { dynasty?: string; type?: string; author?: string }) {
    const dynasties = this.multi(q.dynasty);
    if (dynasties) filter.dynasty = { $in: dynasties };
    const types = this.multi(q.type);
    if (types) filter.type = { $in: types };
    const authors = this.multi(q.author);
    if (authors) {
      const isId = (a: string) => /^[0-9a-f]{24}$/i.test(a) || a.length === 32;
      const ids = authors.filter(isId);
      const names = authors.filter((a) => !isId(a));
      if (ids.length && names.length) filter.$or = [{ authorId: { $in: ids } }, { authorName: { $in: names } }];
      else if (ids.length) filter.authorId = { $in: ids };
      else filter.authorName = { $in: names };
    }
  }

  /** 列表：全参数服务端生效，替代前端并发去重与前端筛体裁 */
  async list(q: PoemQuery) {
    // page 上限 1000：skip=(page-1)*pageSize 必须留在安全整数内，否则 mongodb 驱动直接抛 500
    const page = Math.min(1000, Math.max(1, Number(q.page) || 1));
    const pageSize = Math.min(100, Math.max(1, Number(q.pageSize) || 20));
    const filter: any = {};
    this.applyFilters(filter, q);
    if (q.char) Object.assign(filter, charFilter(q.char));
    if (q.hasContent) filter.hasContent = true;

    // 无任何筛选（诗册总览页最常见的默认列表）时总数用 estimatedDocumentCount（2ms）；
    // 一旦带筛选，分页终点必须精确，才走 countDocuments。
    const hasFilter = Object.keys(filter).length > 0;
    const [total, list] = await Promise.all([
      hasFilter ? this.poemModel.countDocuments(filter) : this.poemModel.estimatedDocumentCount(),
      this.poemModel.find(filter)
        // 只取卡片字段：译文/赏析/注释/intro/source/tags/createdAt/__v 一律不下发
        .select(CARD_FIELDS)
        .sort({ sortNo: -1, _id: 1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
    ]);
    return { total, page, pageSize, pages: Math.ceil(total / pageSize), list };
  }

  /** 详情：一次返回原文+译文+赏析+标签+作者+关联地点，前端不再查本地包 */
  async detail(id: string) {
    // sourceId 是 32 位 hex；Mongo ObjectId 是 24 位。分别构造查询避免 $or 里出现 undefined
    const or: any[] = [{ sourceId: id }];
    if (/^[0-9a-f]{24}$/i.test(id)) or.push({ _id: id });
    // chars / contentFlat 是内部筛选载体，详情页用不到，不随响应下发
    const poem = await this.poemModel.findOne({ $or: or }).select('-chars -contentFlat -__v').lean();
    if (!poem) return null;

    // author 与 links 互不依赖，并行查（原来串行两次往返）；
    // places 依赖 links 的结果，必须在后面单独查。
    // 关联地点唯一真相源是 poem_places 中间表（poems.placeIds 已废弃，避免双写漂移）。
    // 必须用 poem.sourceId 而非入参 id：当 id 是 24 位 Mongo _id 时，关联表存的是 32 位 sourceId，
    // 用 _id 去查永远为空，详情地点会丢失。
    const [author, links] = await Promise.all([
      this.authorModel.findOne({ sourceId: poem.authorId }).lean(),
      this.linkModel.find({
        poemId: { $in: [poem.sourceId, String((poem as any)._id || '')].filter(Boolean) },
      }).lean(),
    ]);
    const places = links.length
      ? await this.placeModel.find({ sourceId: { $in: links.map((l) => l.placeId) } }).lean()
      : [];

    return {
      ...poem,
      author: author ? {
        id: author.sourceId,
        name: author.name,
        dynasty: author.dynasty,
        birthYear: author.birthYear,
        deathYear: author.deathYear,
        years: author.years,
        title: author.title,
        style: author.style,
        // 白话小传优先，回退源原文
        bio: author.bio || author.desc || '',
      } : { name: poem.authorName },
      // source 供前端区分官方种子地点与用户补充地点：官方区只认 local-seed，
      // UGC 地点仍返回（地图导览要能按 poem_id 聚焦到），但不进详情页「官方内容」
      places: places.map((p) => ({
        id: p.sourceId, name: p.name, city: p.city, desc: p.desc, source: p.source,
      })),
    };
  }

  /** 随机：count 一次返回多首；withTotal 时改为 {list,total}，一次请求给前端列表+全库命中数 */
  async random(params: PoemQuery & { count?: number; withTotal?: boolean }) {
    const count = Math.min(30, Math.max(1, Number(params.count) || 1));
    const filter: any = {};
    this.applyFilters(filter, params);
    if (params.char) Object.assign(filter, charFilter(params.char));

    // 名篇池：pool=famous 时限定 hasContent:true（4587 首课本高频篇，100% 带译文或赏析）
    // 不传则全库均匀随机（飞花令/分类页需要大量不同诗，保持全库）
    if (params.pool === 'famous') filter.hasContent = true;

    // 抽样策略：
    //  旧「$limit 2000 + $sample」的窗口是索引顺序的前 2000 条固定集合，
    //  飞花令 char=月 实测 85% 抽到元诗，李白杜甫几乎不出——看似随机实则固定池。
    //  现改为 rand 均匀采样：导入时每首诗写入固定 rand∈[0,1)，配 {chars,rand} 复合索引；
    //  查询随机取阈值 r，rand>=r 升序取 N 条、不足从 rand<r 倒序补。纯索引、分布均匀。
    //  兼容：旧库没有 rand（全 0）时 rand>=r 恒为空，回退原 $sample 路径，
    //  保证本地旧库不炸；正式数据全新导入后自动走新路径。
    const hasFilter = Object.keys(filter).length > 0;
    const SAMPLE_WINDOW = 2000;
    // 与 CARD_FIELDS 等价的白名单投影（aggregate 只能用 $project 包含式写法）
    const projection = {
      sourceId: 1, title: 1, authorId: 1, authorName: 1, dynasty: 1,
      type: 1, content: 1, sortNo: 1, hasContent: 1,
    };
    const legacyPick = () => this.poemModel.aggregate(
      hasFilter
        ? [
            { $match: filter },
            { $limit: SAMPLE_WINDOW },
            { $sample: { size: count } },
            { $project: projection },
          ]
        : [
            { $sample: { size: count } },
            { $project: projection },
          ],
    );
    const pick = async () => {
      const r = Math.random();
      // rand>=r 升序取 N 条：走 {chars:1,rand:1} 或 {rand:1} 索引
      const upper = await this.poemModel.find({ ...filter, rand: { $gte: r } })
        .sort({ rand: 1 }).limit(count).select(CARD_FIELDS).lean();
      if (upper.length >= count) return upper.slice(0, count);
      // 不足则从 rand<r 倒序补（靠近阈值的先补）
      const lower = await this.poemModel.find({ ...filter, rand: { $lt: r } })
        .sort({ rand: -1 }).limit(count - upper.length).select(CARD_FIELDS).lean();
      const merged = [...upper, ...lower];
      // 旧库无 rand（全部为 0）：r>0 时 upper/lower 全空，回退旧路径
      return merged.length ? merged : legacyPick();
    };

    // with_total：按 char（或完整筛选条件）缓存 60 秒。缓存 key 必须包含所有筛选，
    // 否则带 dynasty/type 的筛选会拿到无筛选的总数。
    const totalKey = params.withTotal ? JSON.stringify(filter) : '';
    const cached = totalKey ? this.totalCache.get(totalKey) : null;
    const totalPromise = totalKey && cached && Date.now() - cached.at < 60000
      ? Promise.resolve(cached.value)
      : params.withTotal
        ? this.poemModel.countDocuments(filter).then((v) => {
            this.totalCache.set(totalKey, { at: Date.now(), value: v });
            // 简单容量控制：超过 200 个 key 清掉过期的，避免长期运行内存无界增长
            if (this.totalCache.size > 200) {
              const now = Date.now();
              for (const [k, c] of this.totalCache) if (now - c.at >= 60000) this.totalCache.delete(k);
            }
            return v;
          })
        : Promise.resolve(0);
    const [list, total] = await Promise.all([pick(), totalPromise]);
    // 批量补作者档案：首页「今日一诗」要直接显示诗人小传，而列表诗只带 authorName。
    // 一次 $in 查询把本批作者带上，author 形状与 detail 一致（前端 adaptPoem 据此产出 authorDetail）
    const authorIds = Array.from(new Set(list.map((p: any) => p.authorId).filter(Boolean)));
    const authors = authorIds.length
      ? await this.authorModel.find({ sourceId: { $in: authorIds } }).lean()
      : [];
    const authorMap = new Map(authors.map((a: any) => [a.sourceId, a]));
    for (const p of list as any[]) {
      const a: any = authorMap.get(p.authorId);
      p.author = a
        ? {
            id: a.sourceId, name: a.name, dynasty: a.dynasty,
            birthYear: a.birthYear, deathYear: a.deathYear, years: a.years,
            title: a.title, style: a.style, bio: a.bio || a.desc || '',
          }
        : { name: p.authorName };
    }
    return params.withTotal ? { list, total } : list;
  }
}
