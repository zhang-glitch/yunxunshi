import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { User } from '../../database/schemas/user.schema';
import { Favorite } from '../../database/schemas/favorite.schema';
import { History } from '../../database/schemas/history.schema';
import { Poem } from '../../database/schemas/poem.schema';
import { WechatService } from '../wechat/wechat.service';

const PROFILE_KEYS = ['nickName', 'avatarUrl', 'pinyin', 'recentAuthors'];
const POEM_KEYS = ['poemTitle', 'authorName', 'dynasty'];

/** 朝代足迹的时间顺序；按此排序，库里出现表外名字时排在末尾 */
const DYNASTY_ORDER = ['先秦', '秦', '汉', '三国', '晋', '南北朝', '隋', '唐', '五代十国', '宋', '金', '元', '明', '清'];

function toTime(v: any): number {
  const t = v ? new Date(v).getTime() : NaN;
  return isNaN(t) ? Date.now() : t;
}

/** 用户中心：资料/偏好 + 诗词收藏 + 浏览记录（三张表共用一个 service） */
@Injectable()
export class UsersService {
  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(Favorite.name) private favModel: Model<Favorite>,
    @InjectModel(History.name) private histModel: Model<History>,
    @InjectModel(Poem.name) private poemModel: Model<Poem>,
    private wechat: WechatService,
  ) {}

  // ——— 诗题快照 ———

  /**
   * 快照字段（诗题 / 作者 / 朝代）以官方 poems 表为准，客户端传来的文字只作兜底。
   * 背景：这里曾完全信任客户端文字，前端旧版「简繁切换」把转成繁体的标题、作者、朝代
   * 写进了收藏和浏览记录，导致列表简繁混排、朝代足迹裂成「晋」「晉」两个节点。
   * 改为按 poemId 回查官方原值后，无论客户端传什么、官方数据之后怎么修正，快照都和官方一致。
   * sourceId 是唯一索引，单条写入多一次毫秒级查询；批量写入合并成一次 $in 查询。
   */
  private async officialSnapshots(poemIds: string[]) {
    const map = new Map<string, { poemTitle: string; authorName: string; dynasty: string }>();
    const ids = Array.from(new Set((poemIds || []).map((id) => String(id || '')).filter(Boolean)));
    if (!ids.length) return map;
    const rows: any[] = await this.poemModel.find(
      { sourceId: { $in: ids } },
      { sourceId: 1, title: 1, authorName: 1, dynasty: 1, _id: 0 },
    ).lean();
    (rows || []).forEach((p) => {
      map.set(String(p.sourceId), { poemTitle: p.title || '', authorName: p.authorName || '', dynasty: String(p.dynasty || '') });
    });
    return map;
  }

  /** 客户端传来的快照值（兼容旧客户端：标题可能叫 title，朝代可能是对象） */
  private clientValue(src: any, key: string): string {
    if (!src) return '';
    if (key === 'poemTitle') return String(src.poemTitle || src.title || '');
    if (key === 'authorName') return String(src.authorName || (src.author && src.author.name) || '');
    const d = src.dynasty;
    return String((typeof d === 'string' ? d : (d && d.name)) || '');
  }

  /** 单首：官方有记录就用官方原值，没有（如本地兜底诗）才用客户端传的 */
  private async applySnapshot(set: any, poemId: string, src: any) {
    const official = (await this.officialSnapshots([poemId])).get(poemId) || {} as any;
    POEM_KEYS.forEach((k) => { set[k] = String(official[k] || this.clientValue(src, k)).slice(0, 200); });
  }

  /** 批量：先一次查齐官方原值，再逐条填充 */
  private fillSnapshot(set: any, poemId: string, src: any, official: Map<string, any>) {
    const o = official.get(poemId) || {};
    POEM_KEYS.forEach((k) => { set[k] = String(o[k] || this.clientValue(src, k)).slice(0, 200); });
  }

  // ——— 启动聚合 ———

  /**
   * App 启动一次拿全：资料 + stats + 全量收藏 + 最近 50 条浏览。
   * 原来前端并行发 /users/me + /favorites + /histories 三个请求，
   * 合成一个接口省两次往返；三个方法各自逻辑原样复用，不改行为。
   */
  async bootstrap(userId: string) {
    if (!userId) throw new BadRequestException('缺少用户标识');
    // me() 原本自己 count 两次收藏/浏览，但 favorites.total 与 histories.total 已经有了。
    // 改成先取列表、把它们算出的总数传给 me，6 次查询 -> 4 次。
    // 注意不能并行后回传：me 需要列表结果才有计数，这里保持一次 Promise.all 拿列表，
    // 再用现成计数构造 me（meWithCounts），避免重复查库。
    // 原子建档：并发首访时 upsert 只会插入一次，另一方直接拿已有文档，避免 E11000 500
    const user: any = await this.userModel.findOneAndUpdate(
      { userId },
      { $setOnInsert: { userId, nickName: '诗友' } },
      { upsert: true, new: true, lean: true, setDefaultsOnInsert: true },
    );
    const [favorites, histories] = await Promise.all([
      this.listFavorites(userId),
      this.listHistories(userId),
    ]);
    const me = {
      userId: user.userId,
      nickName: user.nickName || '诗友',
      avatarUrl: user.avatarUrl || '',
      pinyin: !!user.pinyin,
      recentAuthors: user.recentAuthors || [],
      stats: { favorites: favorites.total, views: histories.total },
    };
    return { me, favorites, histories };
  }

  /**
   * 朝代足迹：收藏 + 浏览记录的**全量**按朝代聚合，后端算好给前端展示。
   * 两个口径都必须避开：
   *   1) 不能拿 bootstrap 的镜像算——那里浏览只取最近 50 条；
   *   2) 不能把收藏数和浏览数直接相加——同一首诗两个表都有，会重复计数。
   * 按 poemId 取并集：浏览优先（用户「读过」的语义），收藏只补浏览被清空后仍留存的诗。
   * 两条 aggregate 都走 {userId} 前缀，命中现有 userId 索引，不扫全表。
   */
  async footprint(userId: string) {
    if (!userId) throw new BadRequestException('缺少用户标识');
    const [favRows, histRows] = await Promise.all([
      this.favModel.aggregate([{ $match: { userId } }, { $project: { poemId: 1, dynasty: 1 } }]),
      this.histModel.aggregate([{ $match: { userId } }, { $project: { poemId: 1, dynasty: 1 } }]),
    ]);
    // Map<poemId, dynasty>：后写的历史记录覆盖收藏（同一首诗以浏览侧朝代为准）
    const byPoem = new Map<string, string>();
    (favRows || []).forEach((r: any) => {
      if (r && r.poemId) byPoem.set(String(r.poemId), String(r.dynasty || '').trim());
    });
    (histRows || []).forEach((r: any) => {
      if (!r || !r.poemId) return;
      const d = String(r.dynasty || '').trim();
      // 历史里朝代缺失时不覆盖已有的收藏朝代，避免把有效数据抹成空
      if (d || !byPoem.has(String(r.poemId))) byPoem.set(String(r.poemId), d);
    });
    const counts = new Map<string, number>();
    byPoem.forEach((dynasty) => {
      if (!dynasty) return; // 无朝代信息的诗无法在时间轴上表示，不计入
      counts.set(dynasty, (counts.get(dynasty) || 0) + 1);
    });
    const items = Array.from(counts.entries()).map(([name, count]) => ({ name, count }));
    items.sort((a, b) => {
      const ia = DYNASTY_ORDER.indexOf(a.name);
      const ib = DYNASTY_ORDER.indexOf(b.name);
      const ka = ia < 0 ? DYNASTY_ORDER.length : ia;
      const kb = ib < 0 ? DYNASTY_ORDER.length : ib;
      return ka - kb || a.name.localeCompare(b.name);
    });
    return { items, total: items.reduce((s, i) => s + i.count, 0) };
  }

  // ——— 用户资料 ———

  /** 取资料，首次访问按 userId 自动建档；统计走 countDocuments（登录未接入前用本地 userId 兜底） */
  async me(userId: string) {
    if (!userId) throw new BadRequestException('缺少用户标识');
    // 原子建档（同 bootstrap）：findOne → create → findOne 的并发窗口会产生唯一键冲突
    const user: any = await this.userModel.findOneAndUpdate(
      { userId },
      { $setOnInsert: { userId, nickName: '诗友' } },
      { upsert: true, new: true, lean: true, setDefaultsOnInsert: true },
    );
    const [favorites, views] = await Promise.all([
      this.favModel.countDocuments({ userId }),
      this.histModel.countDocuments({ userId }),
    ]);
    return {
      userId: user.userId,
      nickName: user.nickName || '诗友',
      avatarUrl: user.avatarUrl || '',
      pinyin: !!user.pinyin,
      recentAuthors: user.recentAuthors || [],
      stats: { favorites, views },
    };
  }

  /** 白名单更新偏好，防前端塞入 openid/status 等敏感字段 */
  async updateMe(userId: string, body: any) {
    if (!userId) throw new BadRequestException('缺少用户标识');
    const patch: any = {};
    PROFILE_KEYS.forEach((k) => { if (body && body[k] !== undefined) patch[k] = body[k]; });
    if (Array.isArray(patch.recentAuthors)) patch.recentAuthors = patch.recentAuthors.slice(0, 6);
    if (patch.pinyin !== undefined) patch.pinyin = !!patch.pinyin;
    if (patch.nickName !== undefined) {
      const nick = String(patch.nickName || '').trim().slice(0, 12) || '诗友';
      // 资料场景（scene=1）送审：昵称是用户发布给他人看的文字，命中即拒绝保存
      const openid = await this.wechat.openidOf(userId);
      if (openid) {
        const verdict = await this.wechat.checkText(nick, openid, 1, nick);
        if (verdict === 'risky' || verdict === 'review') {
          throw new BadRequestException('昵称含不适宜的字词，请更换后再试');
        }
      }
      patch.nickName = nick;
    }
    if (patch.avatarUrl !== undefined) {
      const v = String(patch.avatarUrl || '').trim();
      // 微信授权给的是临时链接，前端读成 base64 data URL 后入库；小图 URL 也允许
      if (v && !/^(https?:\/\/|data:image\/(png|jpe?g|webp|gif);base64,)/i.test(v)) {
        throw new BadRequestException('头像格式不正确');
      }
      // 前端已把头像压到 200×200 quality 80（约 8~15KB base64）；
      // 上限从 500KB 收紧到 60KB，防止绕过前端直接塞大图，bootstrap 每次启动都要下发它。
      if (v.length > 60000) throw new BadRequestException('头像过大，请压缩后重试');
      patch.avatarUrl = v;
    }
    await this.userModel.updateOne({ userId }, { $set: patch }, { upsert: true });
    return this.me(userId);
  }

  // ——— 诗词收藏 ———

  /**
   * 我的收藏列表：传 page/pageSize 时分页，不传则返回全量（兼容 App 启动填充内存镜像）。
   * 前端详情页列表走分页，镜像初始化仍拿全量以维持 isFavorite() 同步判定。
   */
  async listFavorites(userId: string, page?: number, pageSize?: number) {
    const filter = { userId };
    const paged = !!(page && pageSize && page > 0 && pageSize > 0);
    // 与其余列表统一：page ≤ 1000、pageSize ≤ 100，避免 Number('1e20') 让 skip 超安全整数
    const safePage = paged ? Math.min(1000, Math.max(1, Math.floor(Number(page)) || 1)) : 1;
    const size = Math.min(100, Math.max(1, Math.floor(Number(pageSize)) || 20));
    const query = this.favModel.find(filter).sort({ createdAt: -1 });
    let total = 0;
    if (paged) {
      total = await this.favModel.countDocuments(filter);
      query.skip((safePage - 1) * size).limit(size);
    }
    const docs = await query.lean();
    if (!paged) total = docs.length;
    return {
      total,
      list: docs.map((f: any) => ({
        poemId: f.poemId,
        poemTitle: f.poemTitle || '',
        authorName: f.authorName || '',
        dynasty: f.dynasty || '',
        createdAt: f.createdAt,
      })),
      pages: paged ? Math.ceil(total / size) : 1,
    };
  }

  /** 收藏一首诗：upsert 幂等，重复点不产生第二条 */
  async addFavorite(userId: string, body: any) {
    const poemId = String((body && body.poemId) || '');
    if (!userId || !poemId) throw new BadRequestException('缺少用户标识或 poemId');
    const set: any = { userId, poemId };
    await this.applySnapshot(set, poemId, body);
    await this.favModel.updateOne({ userId, poemId }, { $set: set }, { upsert: true });
    return { poemId, added: true };
  }

  async removeFavorite(userId: string, poemId: string) {
    if (!userId || !poemId) throw new BadRequestException('缺少用户标识或 poemId');
    const r = await this.favModel.deleteOne({ userId, poemId });
    return { poemId, removed: r.deletedCount > 0 };
  }

  /** 本地 storage 迁移：批量幂等导入 */
  async batchFavorites(userId: string, items: any[]) {
    if (!userId) throw new BadRequestException('缺少用户标识');
    const list = Array.isArray(items) ? items : [];
    const official = await this.officialSnapshots(list.map((it: any) => String((it && it.poemId) || (it && it.id) || '')));
    const ops = list.map((it: any) => {
      const poemId = String((it && it.poemId) || (it && it.id) || '');
      const set: any = { userId, poemId };
      this.fillSnapshot(set, poemId, it, official);
      return { updateOne: { filter: { userId, poemId }, update: { $set: set }, upsert: true } };
    }).filter((op: any) => op.updateOne.update.$set.poemId);
    if (ops.length) await this.favModel.bulkWrite(ops as any);
    return { total: ops.length };
  }

  // ——— 浏览记录 ———

  /**
   * 浏览记录：统计取全量 countDocuments。
   * - 传 page/pageSize：按页取，无 50 条上限（独立列表页滚动加载）。
   * - 不传：取最近 50 条，供 App 启动填充内存镜像（同步 getHistory()[0] 依赖它）。
   */
  async listHistories(userId: string, page?: number, pageSize?: number) {
    const filter = { userId };
    const paged = !!(page && pageSize && page > 0 && pageSize > 0);
    const safePage = paged ? Math.min(1000, Math.max(1, Math.floor(Number(page)) || 1)) : 1;
    const size = paged ? Math.min(100, Math.max(1, Math.floor(Number(pageSize)) || 20)) : 50;
    const [total, docs] = await Promise.all([
      this.histModel.countDocuments(filter),
      paged
        ? this.histModel.find(filter).sort({ viewedAt: -1 }).skip((safePage - 1) * size).limit(size).lean()
        : this.histModel.find(filter).sort({ viewedAt: -1 }).limit(size).lean(),
    ]);
    return {
      total,
      list: docs.map((h: any) => ({
        poemId: h.poemId,
        poemTitle: h.poemTitle || '',
        authorName: h.authorName || '',
        dynasty: h.dynasty || '',
        viewedAt: h.viewedAt,
      })),
      pages: paged ? Math.ceil(total / size) : 1,
    };
  }

  /** 记录浏览：按 {userId, poemId} 去重，重复浏览只更新 viewedAt，不新增文档 */
  async addHistory(userId: string, body: any) {
    const poemId = String((body && body.poemId) || '');
    if (!userId || !poemId) throw new BadRequestException('缺少用户标识或 poemId');
    const viewedAt = new Date(toTime(body && body.viewedAt));
    const set: any = { userId, poemId, viewedAt };
    await this.applySnapshot(set, poemId, body);
    await this.histModel.updateOne({ userId, poemId }, { $set: set }, { upsert: true });
    return { poemId, viewedAt };
  }

  async removeHistory(userId: string, poemId: string) {
    if (!userId || !poemId) throw new BadRequestException('缺少用户标识或 poemId');
    const r = await this.histModel.deleteOne({ userId, poemId });
    return { poemId, removed: r.deletedCount > 0 };
  }

  async clearHistories(userId: string) {
    if (!userId) throw new BadRequestException('缺少用户标识');
    const r = await this.histModel.deleteMany({ userId });
    return { removed: r.deletedCount || 0 };
  }

  /** 本地迁移：同一首诗只保留最新 viewedAt，再幂等 upsert */
  async batchHistories(userId: string, items: any[]) {
    if (!userId) throw new BadRequestException('缺少用户标识');
    const latest = new Map<string, { viewedAt: number; data: any }>();
    (Array.isArray(items) ? items : []).forEach((it: any) => {
      const poemId = String((it && (it.poemId || it.id)) || '');
      if (!poemId) return;
      const viewedAt = toTime(it && it.viewedAt);
      if (!latest.has(poemId) || viewedAt > latest.get(poemId).viewedAt) {
        latest.set(poemId, { viewedAt, data: it });
      }
    });
    const official = await this.officialSnapshots(Array.from(latest.keys()));
    const ops = Array.from(latest.entries()).map(([poemId, entry]) => {
      const set: any = { userId, poemId, viewedAt: new Date(entry.viewedAt) };
      this.fillSnapshot(set, poemId, entry.data, official);
      return { updateOne: { filter: { userId, poemId }, update: { $set: set }, upsert: true } };
    });
    if (ops.length) await this.histModel.bulkWrite(ops as any);
    return { total: ops.length };
  }
}
