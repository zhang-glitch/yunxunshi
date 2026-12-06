import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Contribution } from '../../database/schemas/contribution.schema';
import { Place } from '../../database/schemas/place.schema';
import { PoemPlace } from '../../database/schemas/poem-place.schema';
import { Poem } from '../../database/schemas/poem.schema';
import { GeoService } from './geo.service';
import { WechatService } from '../wechat/wechat.service';

const SECTION_KEYS = ['translation', 'appreciation', 'annotation', 'place', 'authorBio', 'tags', 'intro'];
const SECTIONS: Array<{ key: string; label: string; type: 'string' | 'array' | 'places'; max: number }> = [
  { key: 'translation', label: '译文', type: 'string', max: 2000 },
  { key: 'appreciation', label: '赏析', type: 'string', max: 2000 },
  { key: 'annotation', label: '字词注释', type: 'array', max: 20 },
  { key: 'place', label: '诗中地', type: 'places', max: 10 },
  { key: 'authorBio', label: '诗人小传', type: 'string', max: 2000 },
  { key: 'tags', label: '意象标签', type: 'array', max: 20 },
  { key: 'intro', label: '创作背景', type: 'string', max: 2000 },
];

/**
 * 按入库格式强校验单个 section 的 payload，返回错误文案数组（空数组=合法）。
 * 规则须与前端 contribution.js 的 validateSectionPayload 保持一致。
 */
function validateSectionPayload(section: string, payload: any): string[] {
  const meta = SECTIONS.find((s) => s.key === section);
  const errors: string[] = [];
  if (!meta) return ['未知的补充项目：' + String(section || '')];
  const label = meta.label;
  if (payload === null || payload === undefined) return [label + '：内容为空'];
  const isPlaceholder = (t: string) => /^(不详|待补充|暂无|略|无|N\/A|null|undefined)$/i.test(t);

  if (meta.type === 'string') {
    if (typeof payload !== 'string') return [label + '：必须是文字内容'];
    const t = payload.trim();
    if (!t) return [label + '：内容不能为空'];
    if (t.length > meta.max) errors.push(label + '：最多 ' + meta.max + ' 字（当前 ' + t.length + ' 字）');
    if (isPlaceholder(t)) errors.push(label + '：不能填「' + t + '」这类占位内容');
    return errors;
  }

  if (!Array.isArray(payload)) return [label + '：必须是列表格式'];
  if (!payload.length) return [label + '：至少填写 1 项'];
  if (payload.length > meta.max) errors.push(label + '：最多 ' + meta.max + ' 项（当前 ' + payload.length + ' 项）');

  payload.forEach((item: any, i: number) => {
    const at = label + '第 ' + (i + 1) + ' 项';
    if (meta.type === 'array') {
      if (typeof item !== 'string') { errors.push(at + '：必须是文字'); return; }
      const t = item.trim();
      if (!t) errors.push(at + '：不能为空');
      else if (t.length > 200) errors.push(at + '：最多 200 字（当前 ' + t.length + ' 字）');
      else if (isPlaceholder(t)) errors.push(at + '：不能是占位内容');
      return;
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) { errors.push(at + '：格式不正确'); return; }
    const allowed = ['name', 'city', 'desc', 'longitude', 'latitude'];
    const unknown = Object.keys(item).filter((k) => allowed.indexOf(k) < 0);
    if (unknown.length) errors.push(at + '：含不支持的字段 ' + unknown.slice(0, 4).join('、'));
    if (typeof item.name !== 'string' || !item.name.trim()) errors.push(at + '：缺少地点名称');
    else if (item.name.trim().length > 60) errors.push(at + '：名称最多 60 字');
    ([['city', '城市', 60], ['desc', '说明', 300]] as Array<[string, string, number]>).forEach(([k, cn, max]) => {
      const v = item[k];
      if (v === undefined || v === null) return;
      if (typeof v !== 'string') errors.push(at + '：' + cn + '必须是文字');
      else if (v.length > max) errors.push(at + '：' + cn + '最多 ' + max + ' 字');
    });
    if (item.longitude !== null && item.longitude !== undefined) {
      errors.push(at + '：坐标必须留空（由系统补全）');
    } else if (item.latitude !== null && item.latitude !== undefined) {
      errors.push(at + '：坐标必须留空（由系统补全）');
    }
  });
  return errors;
}

function newId(prefix = 'c') {
  return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/** 整请求预算：外部 API 串行曾让单次提交几十秒占满事件循环 */
const REQUEST_BUDGET_MS = 15_000;

/** 简单有界并发池（不引依赖）：结果按输入顺序回写，任何一项抛错整批拒绝 */
async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return results;
}

/** 用同一截止时间包住每个外部调用，超时后不再继续发请求 */
function budgetGuard(deadline: number) {
  return <T>(p: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('request budget exceeded')), Math.max(1, deadline - Date.now()));
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

@Injectable()
export class ContributionsService {
  constructor(
    @InjectModel(Contribution.name) private model: Model<Contribution>,
    @InjectModel(Place.name) private placeModel: Model<Place>,
    @InjectModel(PoemPlace.name) private linkModel: Model<PoemPlace>,
    @InjectModel(Poem.name) private poemModel: Model<Poem>,
    private geo: GeoService,
    private wechat: WechatService,
  ) {}

  /** 详情页一次返回 7 个 section 的补充总数/topN；官方内容由前端本地持有，不在本接口传输 */
  async overview(poemId: string, userId?: string) {
    // 原来把该诗全部 UGC（含 select:false 的 likedBy/favedBy 全数组）拉回内存再 slice，
    // 只展示 top2 却传输全量。改为服务端聚合：每组只保留 topN，并用 $in 把点赞/收藏
    // 压成布尔，内部去重数组完全不出库。
    const uid = userId || '';
    const grouped: any[] = await this.model.aggregate([
      { $match: { poemId, status: 'published' } },
      {
        $group: {
          _id: '$section',
          total: { $sum: 1 },
          items: {
            $topN: {
              // tags 不是独立 tab，要给靠后的背景按批次配标签，放宽到 100；其余只取 top2
              n: { $cond: [{ $eq: ['$_id', 'tags'] }, 100, 2] },
              sortBy: { likeCount: -1, createdAt: 1, _id: 1 },
              output: {
                sourceId: '$sourceId',
                poemId: '$poemId',
                poemTitle: '$poemTitle',
                section: '$section',
                payload: '$payload',
                authorId: '$authorId',
                authorName: '$authorName',
                likeCount: { $max: [0, { $ifNull: ['$likeCount', 0] }] },
                favCount: { $max: [0, { $ifNull: ['$favCount', 0] }] },
                status: '$status',
                source: '$source',
                schemaVersion: '$schemaVersion',
                createdAt: '$createdAt',
                updatedAt: '$updatedAt',
                liked: uid ? { $in: [uid, { $ifNull: ['$likedBy', []] }] } : false,
                faved: uid ? { $in: [uid, { $ifNull: ['$favedBy', []] }] } : false,
              },
            },
          },
        },
      },
    ]);
    const sections: any = {};
    SECTION_KEYS.forEach((k) => { sections[k] = { items: [], total: 0 }; });
    grouped.forEach((g) => {
      if (SECTION_KEYS.indexOf(g._id) < 0) return;
      sections[g._id] = { items: g.items || [], total: g.total || 0 };
    });
    return { poemId, sections };
  }

  /** 某 section 的 UGC 分页 */
  async list(poemId: string, section: string, page = 1, pageSize = 20, userId?: string) {
    const safePage = Math.min(1000, Math.max(1, Math.floor(Number(page)) || 1));
    const size = Math.min(100, Math.max(1, Math.floor(Number(pageSize)) || 20));
    const filter: any = { status: 'published' };
    if (poemId) filter.poemId = poemId;
    if (section) filter.section = section;
    const [total, docs] = await Promise.all([
      this.model.countDocuments(filter),
      this.model.find(filter)
        .select('+likedBy +favedBy')
        .sort({ likeCount: -1, createdAt: 1, _id: 1 })
        .skip((safePage - 1) * size)
        .limit(size)
        .lean(),
    ]);
    const list = docs.map((c) => this.decorate(c, userId));
    return { list, total, page: safePage, pageSize: size, pages: Math.ceil(total / size) };
  }

  /**
   * 「我的」页三个入口的计数：一次返回 contrib / fav / liked。
   * 口径与 mine() 完全一致（不加 status 过滤），保证入口数字与点进去后的分页 total 对得上。
   */
  async counts(userId: string) {
    if (!userId) return { contrib: 0, fav: 0, liked: 0 };
    const [contrib, fav, liked] = await Promise.all([
      this.model.countDocuments({ authorId: userId }),
      this.model.countDocuments({ favedBy: userId }),
      this.model.countDocuments({ likedBy: userId }),
    ]);
    return { contrib, fav, liked };
  }

  /** 提交一批 section；place 额外做地理编码并入库到 places + poem_places */
  async submit(body: any, headerUserId?: string) {
    const poemId = String((body && body.poemId) || '');
    const items = Array.isArray(body && body.items) ? body.items : [];
    if (!poemId || !items.length) throw new BadRequestException('poemId 与 items 不能为空');
    if (items.length > 20) throw new BadRequestException('一次最多提交 20 项补充');
    const deadline = Date.now() + REQUEST_BUDGET_MS;
    const withBudget = budgetGuard(deadline);

    // 署名身份以服务端收到的身份头为准，body.authorId 只在无身份头时兜底。
    // 原实现完全信任 body.authorId，攻击者可冒充任意用户署名；这里至少让"带身份头的请求"无法伪造。
    const authorId = String(headerUserId || (body && body.authorId) || '') || newId('u');
    const authorName = String((body && body.authorName) || '') || '诗友';
    const now = new Date();

    // 第一轮：全部校验，任何一项不通过就整批拒绝，绝不部分写库
    const prepared: Array<{ section: string; payload: any }> = [];
    for (const it of items) {
      const section = String((it && it.section) || '');
      if (SECTION_KEYS.indexOf(section) < 0) continue;
      const payload = it.payload;
      const empty = Array.isArray(payload) ? payload.length === 0 : (payload === null || payload === undefined || String(payload).trim() === '');
      if (empty) continue;
      // 服务端兜底强校验：前端校验可被绕过（直调 API），这里按同一套入库格式拒绝脏数据
      const errors = validateSectionPayload(section, payload);
      if (errors.length) throw new BadRequestException(errors.join('；'));
      prepared.push({ section, payload });
    }
    if (!prepared.length) throw new BadRequestException('没有可提交的内容');

    // 诗中地：数量封顶后并发 geocode（最多 3 路），失败/超时整批拒绝，
    // 与原来「定位不到就不写库」的语义一致——绝不编造坐标。
    const placeTasks: Array<{ name: string; city: string }> = [];
    prepared.forEach(({ section, payload }) => {
      if (section !== 'place' || !Array.isArray(payload)) return;
      payload.forEach((p: any) => placeTasks.push({
        name: String((p && p.name) || '').trim().slice(0, 60),
        city: String((p && p.city) || '').trim().slice(0, 60),
      }));
    });
    if (placeTasks.length > 5) throw new BadRequestException('一次最多提交 5 个地点');
    const geoCache = new Map<string, { lat: number; lng: number; level: 'poi' | 'city'; city: string }>();
    const geocodes = await mapLimit(placeTasks, 3, async (t) => {
      try { return await withBudget(this.geo.geocode(t.name, t.city)); }
      catch { return null; } // 超时等同定位不到，由下方统一拒绝
    });
    geocodes.forEach((geo, i) => {
      const t = placeTasks[i];
      if (!geo || !geo.city) throw new BadRequestException('请填写正确地点：' + t.name + '（未能定位，请检查地点名并填写所在城市）');
      geoCache.set(t.name + '|' + t.city, geo as any);
    });

    // 跨字段规则：标签只在「有背景」时展示，单独提交的 tags 记录永远不会显示。
    // 服务端必须兜底（前端校验可被直调 API 绕过），与前端 buildItems 保持同一条规则。
    const preparedSections = prepared.map((p) => p.section);
    if (preparedSections.indexOf('tags') >= 0 && preparedSections.indexOf('intro') < 0) {
      throw new BadRequestException('意象标签必须与创作背景一起补充，不能单独提交');
    }

    // 诗题快照以官方 poems 表为准，客户端传的文字只作兜底。
    // 与收藏/浏览同理：不能让客户端的显示字形（如旧版繁体）进库；sourceId 是唯一索引，查询开销可忽略。
    const poem = await this.poemModel.findOne({ sourceId: poemId }, { title: 1, _id: 0 }).lean();
    const poemTitle = String((poem && poem.title) || (body && body.poemTitle) || '');

    // 内容安全：在地理编码和写库之前送审；违规内容整批拒绝，与其它校验口径一致。
    // 署名与诗题会随 decorate 公开展示，必须和正文一起送审，否则违规文字可从署名位绕过
    await this.moderate(prepared, authorId, [authorName, poemTitle], withBudget);

    // 第二轮：校验全部通过后才真正写库。预算已耗尽就直接拒绝，不再发起写操作。
    // 不用 MongoDB 事务——本地单机 mongod 默认非副本集，事务会直接报错。
    // 改用补偿式回滚：任一步失败就删除本次已创建的 contribution，避免"部分写库"。
    // places / poem_places 是 upsert 幂等的共享地点，重复写无害，无需回滚。
    if (Date.now() >= deadline) throw new BadRequestException('提交处理超时，请稍后重试');
    const created = prepared.map(({ section, payload }) => ({
      sourceId: newId('c'),
      poemId,
      poemTitle,
      section,
      payload,
      authorId,
      authorName,
      likeCount: 0,
      favCount: 0,
      status: 'published', // 先直接写库；status 字段预留后续审核
      source: String((body && body.source) || 'ai-paste'),
      schemaVersion: 1,
      createdAt: now,
      updatedAt: now,
      likedBy: [] as string[],
      favedBy: [] as string[],
    }));
    try {
      // 一次 bulkWrite 替代逐条 create：20 项从 20 次往返降到 1 次
      await this.model.bulkWrite(created.map((doc) => ({ insertOne: { document: doc } })) as any);
      for (const { section, payload } of prepared) {
        // 诗中地：复用预检坐标，upsert 到 places + poem_places
        if (section === 'place' && Array.isArray(payload)) {
          await this.attachPlaces(poemId, payload, geoCache);
        }
      }
    } catch (e) {
      if (created.length) {
        await this.model.deleteMany({ sourceId: { $in: created.map((c) => c.sourceId) } });
      }
      throw e;
    }
    return created.map((c) => this.decorate(c, authorId));
  }

  /**
   * 内容安全送审：把一批 section 里的全部文字抽出来合并检测，命中即整批拒绝。
   * 未登录（无 openid）/ 凭证未配 / 微信接口不可用时跳过，不把系统故障转嫁给用户。
   */
  private async moderate(
    prepared: Array<{ section: string; payload: any }>,
    authorId: string,
    extra: string[] = [],
    withBudget: <T>(p: Promise<T>) => Promise<T> = (p) => p,
  ) {
    const parts: string[] = extra.filter((x) => !!x && typeof x === 'string');
    prepared.forEach(({ payload }) => {
      if (typeof payload === 'string') {
        parts.push(payload.trim());
      } else if (Array.isArray(payload)) {
        payload.forEach((item: any) => {
          if (typeof item === 'string') parts.push(item.trim());
          else if (item && typeof item === 'object') {
            ['name', 'city', 'desc'].forEach((k) => {
              if (typeof item[k] === 'string') parts.push(item[k].trim());
            });
          }
        });
      }
    });
    const text = parts.filter(Boolean).join('\n');
    if (!text) return;

    const openid = await this.wechat.openidOf(authorId);
    if (!openid) return; // 本地身份没有 openid，微信接口无法调用

    // 微信单条上限 2500 字；长文本分块并行送审（最多 3 路），正常提交只有 1 块
    const chunks: string[] = [];
    for (let i = 0; i < text.length; i += 2500) chunks.push(text.slice(i, i + 2500));
    const verdicts = await mapLimit(chunks, 3, async (chunk) => {
      // 失败/超时按 skip 放行：与 checkText 的「不可判定不阻断用户」口径一致
      try { return await withBudget(this.wechat.checkText(chunk, openid, 2)); }
      catch { return 'skip'; }
    });
    if (verdicts.some((v) => v === 'risky' || v === 'review')) {
      throw new BadRequestException('补充内容含不适宜发布的信息，请修改后重试');
    }
  }

  /** 地名 → 坐标/规范城市名 → places + 关联表；重复地点复用，避免脏数据 */
  private async attachPlaces(poemId: string, places: any[], geoCache?: Map<string, { lat: number; lng: number; level: 'poi' | 'city'; city: string }>) {
    for (const p of places) {
      if (!p || !p.name) continue;
      const name = String(p.name).trim().slice(0, 60);
      const city = String(p.city || '').trim().slice(0, 60); // 用户原文，只作定位线索
      const geo = (geoCache && geoCache.get(name + '|' + city)) || await this.geo.geocode(name, city);
      // 预检已保证有坐标；这里仍保留防御：定位不到就不落库
      if (!geo) continue;

      // places.city 只写规范化标准名（内置表 key / 腾讯解析值），用户乱填的「生活」「火星」进不来
      const standardCity = geo.city;
      // sourceId 纳入规范化城市：不同城市的同名地点（如多地都有「中山公园」）必须各自独立，
      // 否则后来者 upsert 会覆盖先者的坐标/城市，且 poem_places 关联错乱。
      const sourceId = 'place-' + standardCity + '-' + name;
      await this.placeModel.updateOne(
        { sourceId },
        {
          $set: {
            name,
            city: standardCity,
            desc: String(p.desc || '').slice(0, 300),
            lat: geo.lat,
            lng: geo.lng,
            source: 'ugc',
          },
          $setOnInsert: { aliases: [] },
        },
        { upsert: true },
      );
      await this.linkModel.updateOne(
        { poemId, placeId: sourceId },
        { $setOnInsert: { relation: 'mentioned' } },
        { upsert: true },
      );
    }
  }

  /**
   * 幂等点赞：按业务 sourceId 定位（前端拿到的是 sourceId，不是 Mongo _id）。
   * 用「条件更新」替代先查后改：把幂等条件放进 filter，只有状态真正变化才 $inc，
   * 一次 findOneAndUpdate 原子完成，避免并发双击时 likedBy 只有 1 人但 likeCount=2。
   */
  async toggleLike(id: string, userId: string, on: boolean) {
    if (!userId) throw new BadRequestException('缺少用户标识');
    const filter: any = on
      ? { sourceId: id, likedBy: { $ne: userId } }
      : { sourceId: id, likedBy: userId };
    const updated = await this.model.findOneAndUpdate(
      filter,
      on
        ? { $addToSet: { likedBy: userId }, $inc: { likeCount: 1 } }
        : { $pull: { likedBy: userId }, $inc: { likeCount: -1 } },
      { new: true },
    ).select('+likedBy').lean();
    if (updated) {
      return { liked: on, likeCount: Math.max(0, (updated as any).likeCount || 0) };
    }
    // 未匹配：要么记录不存在，要么状态本就一致。读一次返回当前值，不修改。
    const doc = await this.model.findOne({ sourceId: id }).select('+likedBy').lean();
    if (!doc) throw new BadRequestException('记录不存在');
    return { liked: on, likeCount: Math.max(0, (doc as any).likeCount || 0) };
  }

  async toggleFav(id: string, userId: string, on: boolean) {
    if (!userId) throw new BadRequestException('缺少用户标识');
    const filter: any = on
      ? { sourceId: id, favedBy: { $ne: userId } }
      : { sourceId: id, favedBy: userId };
    const updated = await this.model.findOneAndUpdate(
      filter,
      on
        ? { $addToSet: { favedBy: userId }, $inc: { favCount: 1 } }
        : { $pull: { favedBy: userId }, $inc: { favCount: -1 } },
      { new: true },
    ).select('+favedBy').lean();
    if (updated) {
      return { faved: on, favCount: Math.max(0, (updated as any).favCount || 0) };
    }
    const doc = await this.model.findOne({ sourceId: id }).select('+favedBy').lean();
    if (!doc) throw new BadRequestException('记录不存在');
    return { faved: on, favCount: Math.max(0, (doc as any).favCount || 0) };
  }

  /**
   * 我的补充 / 我收藏的补充：传 page/pageSize 时分页，不传则返回全量。
   * section 按模块筛选（intro 含并入的 tags，与详情页/查看全部页一致）；sections 一次聚合出各模块计数。
   */
  async mine(userId: string, type: string, page?: number, pageSize?: number, section?: string) {
    // 三种「我的」维度：收藏的补充 / 我点赞的补充 / 我提交的补充
    const base: any = type === 'fav' ? { favedBy: userId }
      : type === 'liked' ? { likedBy: userId }
        : { authorId: userId };

    // 一次聚合出各模块条数，避免前端为 tab 计数发 6 次请求
    const grouped = await this.model.aggregate([
      { $match: base },
      { $group: { _id: '$section', n: { $sum: 1 } } },
    ]);
    const sections: any = {};
    grouped.forEach((g: any) => { sections[g._id] = g.n; });
    if (sections.tags) {
      sections.intro = (sections.intro || 0) + sections.tags;
      delete sections.tags;
    }

    const filter: any = Object.assign({}, base);
    if (section && section !== 'all' && SECTION_KEYS.indexOf(section) >= 0) {
      filter.section = section === 'intro' ? { $in: ['intro', 'tags'] } : section;
    }
    // 不传 page/page_size 才是「全量」模式（mine() 取计数用）。
    // 一旦传了就 clamp 到合法范围：page=0 曾被判为不分页，导致无 limit 全量拉取。
    const paged = page !== undefined && page !== null || pageSize !== undefined && pageSize !== null;
    const safePage = Math.min(1000, Math.max(1, Math.floor(Number(page)) || 1));
    const size = Math.min(100, Math.max(1, Math.floor(Number(pageSize)) || 20));
    const query = this.model.find(filter)
      .select('+likedBy +favedBy')
      .sort({ createdAt: -1, _id: 1 });
    let total = 0;
    if (paged) {
      total = await this.model.countDocuments(filter);
      query.skip((safePage - 1) * size).limit(size);
    }
    const all = await query.lean();
    if (!paged) total = all.length;
    return {
      list: all.map((c) => this.decorate(c, userId)),
      total,
      page: safePage,
      pageSize: size,
      pages: paged ? Math.ceil(total / size) : 1,
      sections,
    };
  }

  /** 输出白名单：绝不把 likedBy/favedBy 这类内部去重数组返回前端 */
  private decorate(c: any, userId?: string) {
    return {
      sourceId: c.sourceId,
      poemId: c.poemId,
      poemTitle: c.poemTitle,
      section: c.section,
      payload: c.payload,
      authorId: c.authorId,
      authorName: c.authorName,
      likeCount: Math.max(0, c.likeCount || 0),
      favCount: Math.max(0, c.favCount || 0),
      status: c.status,
      source: c.source,
      schemaVersion: c.schemaVersion,
      createdAt: c.createdAt,
      updatedAt: c.updatedAt,
      liked: userId ? (c.likedBy || []).indexOf(userId) >= 0 : false,
      faved: userId ? (c.favedBy || []).indexOf(userId) >= 0 : false,
    };
  }
}
