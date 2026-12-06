import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { createHash } from 'crypto';
import * as https from 'https';
import { User } from '../../database/schemas/user.schema';
import { Favorite } from '../../database/schemas/favorite.schema';
import { History } from '../../database/schemas/history.schema';
import { Contribution } from '../../database/schemas/contribution.schema';
import { UsersService } from './users.service';
import { signToken } from '../../common/auth-token';

/** jscode2session 返回体（只取需要的字段，其它 errcode/errmsg 用于判错） */
interface SessionResult {
  openid?: string;
  unionid?: string;
  errcode?: number;
  errmsg?: string;
}

/** 调微信 code2Session。凭证缺失或微信侧报错都抛 BadRequestException，由前端决定降级策略 */
function code2Session(code: string, appid: string, secret: string): Promise<SessionResult> {
  const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${encodeURIComponent(appid)}&secret=${encodeURIComponent(secret)}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        try {
          resolve(JSON.parse(body) as SessionResult);
        } catch (e) {
          reject(new BadRequestException('微信登录返回格式异常'));
        }
      });
    });
    req.setTimeout(8000, () => req.destroy(new Error('timeout')));
    req.on('error', () => reject(new BadRequestException('微信登录服务暂不可用')));
  });
}

/**
 * 微信登录：code → openid → 稳定 userId。
 *
 * 身份设计：userId = 'u_' + sha256(openid).前16位。
 *  - 同一个微信号换手机 openid 不变 → userId 不变 → 补充/收藏/浏览全部找回
 *  - 不把 openid 明文下发前端，也不作为业务表外键
 *
 * 旧身份迁移：前端把本机旧随机 userId 作为 legacyUserId 传入，后端把该 ID 名下的
 * contributions / favorites / histories 归属改到新 ID，并继承旧用户资料。
 * 迁移是幂等的：updateMany 的条件是旧 ID，执行完就没有旧 ID 记录了。
 */
@Injectable()
export class AuthService {
  constructor(
    @InjectModel(User.name) private userModel: Model<User>,
    @InjectModel(Favorite.name) private favModel: Model<Favorite>,
    @InjectModel(History.name) private histModel: Model<History>,
    @InjectModel(Contribution.name) private contribModel: Model<Contribution>,
    private readonly users: UsersService,
  ) {}

  get appid(): string { return process.env.WX_APPID || ''; }

  isConfigured(): boolean {
    return !!(process.env.WX_APPID && process.env.WX_APPSECRET);
  }

  /**
   * legacyUserId 是客户端自报的旧身份：只接受本机随机 ID 的格式，且不能等于服务端按
   * openid 派生的新 ID。未传时（controller 传空串）直接跳过迁移，保持老客户端兼容。
   * 前端格式为 'u_' + base36 时间戳 + 6 位随机，长度落在 8~32 区间内。
   */
  private checkLegacyUserId(legacyUserId: string, userId: string): string {
    if (!legacyUserId) return '';
    // 老客户端/升级路径可能把「按 openid 派生的稳定 ID」原样当 legacyUserId 传上来。
    // 此时新旧 ID 相同，本就无需迁移；静默视为「不迁移」而不是抛 400 把用户挡在登录之外。
    // 安全性：userId 由本次 code 的 openid 派生，客户端无法指定成他人 ID，跳过迁移无风险。
    if (legacyUserId === userId) return '';
    if (!/^u_[0-9a-zA-Z]{8,32}$/.test(legacyUserId)) {
      throw new BadRequestException('legacyUserId 格式不正确');
    }
    return legacyUserId;
  }

  async login(code: string, legacyUserId?: string): Promise<any> {
    if (!this.isConfigured()) {
      throw new BadRequestException('微信登录未配置（缺少 WX_APPID / WX_APPSECRET）');
    }
    if (!code) throw new BadRequestException('缺少微信登录 code');

    const session = await code2Session(code, this.appid, process.env.WX_APPSECRET as string);
    if (!session || session.errcode || !session.openid) {
      throw new BadRequestException((session && session.errmsg) || '微信登录失败，请重试');
    }

    const openid = session.openid;
    const userId = 'u_' + createHash('sha256').update(openid).digest('hex').slice(0, 16);
    // 返回真正需要迁移的旧 ID：空串表示「无需迁移」（未传 / 与当前 ID 相同）
    const legacyId = this.checkLegacyUserId(legacyUserId || '', userId);

    // 首次登录：以旧身份资料为初始值，避免署名/头像/偏好归零。
    // 安全：legacyId 是客户端自报的，必须确认它确实是"未绑定微信的本地遗留账号"，
    // 否则攻击者拿自己的 code + 受害者的 userId 就能把对方数据全量迁移到自己名下。
    let legacyUser: any = null;
    if (legacyId) {
      const candidate: any = await this.userModel.findOne({ userId: legacyId }).lean();
      // 只有不带 openid 的文档才是可迁移的本地遗留账号；带 openid 的是已绑定的正式用户，拒绝迁移
      if (candidate && !candidate.openid) legacyUser = candidate;
    }

    // 原子建档：并发首登时 upsert 只插一次，避免第二个 create 撞 openid/userId 唯一键。
    // 预查只用于 isNew 标记和区分「新用户写初始资料 / 老用户更新登录时间」；
    // 即使两请求并发都判定为新，$setOnInsert 也只生效一次，另一个直接拿到已建好的文档。
    const existing: any = await this.userModel.findOne({ openid }).lean();
    const isNew = !existing;
    const now = new Date();
    const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
    const legacy = legacyUser;
    const user: any = await this.userModel.findOneAndUpdate(
      { openid },
      isNew
        ? {
            $setOnInsert: {
              userId,
              openid,
              unionid: session.unionid || '',
              nickName: (legacy && legacy.nickName) || '诗友' + suffix,
              avatarUrl: (legacy && legacy.avatarUrl) || '',
              pinyin: !!(legacy && legacy.pinyin),
              recentAuthors: (legacy && legacy.recentAuthors) || [],
              lastLoginAt: now,
            },
          }
        : { $set: { lastLoginAt: now, ...(session.unionid ? { unionid: session.unionid } : {}) } },
      { upsert: true, new: true, lean: true, setDefaultsOnInsert: true },
    );

    // 只有校验通过的本地遗留账号才允许迁移；已绑定 openid 的 ID 一律跳过
    const migrated = legacyUser
      ? await this.migrateLegacy(legacyId, userId)
      : { contributions: 0, favorites: 0, histories: 0, likes: 0, favs: 0 };

    const profile = await this.users.me(userId);
    // token 只在这里签发：后续请求服务端只信 token 里的 uid，不再采信明文 userId。
    return Object.assign({}, profile, { isNew, migrated, token: signToken(userId) });
  }

  /** 把旧随机 ID 名下的全部归属改到稳定 ID。幂等；重复键冲突时跳过该条，不中断登录 */
  private async migrateLegacy(oldId: string, newId: string) {
    const result = { contributions: 0, favorites: 0, histories: 0, likes: 0, favs: 0 };
    try {
      const c = await this.contribModel.updateMany({ authorId: oldId }, { $set: { authorId: newId } });
      result.contributions = c.modifiedCount || 0;
      // 用 $map 替换数组里"所有"等于 oldId 的元素。
      // 原来的 'likedBy.$' 只替换第一个匹配项，且要求查询命中数组字段；
      // 若同一文档里 oldId 因历史重复出现多次会残留脏数据。
      const l = await this.contribModel.updateMany(
        { likedBy: oldId },
        [{ $set: { likedBy: { $map: { input: '$likedBy', as: 'u', in: { $cond: [{ $eq: ['$$u', oldId] }, newId, '$$u'] } } } } }],
      );
      result.likes = l.modifiedCount || 0;
      const f = await this.contribModel.updateMany(
        { favedBy: oldId },
        [{ $set: { favedBy: { $map: { input: '$favedBy', as: 'u', in: { $cond: [{ $eq: ['$$u', oldId] }, newId, '$$u'] } } } } }],
      );
      result.favs = f.modifiedCount || 0;
      const vf = await this.favModel.updateMany({ userId: oldId }, { $set: { userId: newId } });
      result.favorites = vf.modifiedCount || 0;
      const vh = await this.histModel.updateMany({ userId: oldId }, { $set: { userId: newId } });
      result.histories = vh.modifiedCount || 0;
      // 旧用户文档只作身份迁移用，资料已继承，删除避免残留
      await this.userModel.deleteOne({ userId: oldId });
    } catch (e: any) {
      // E11000 = 新身份下已有同 poemId 记录（理论上不会发生），跳过重复项即可
      if (e && e.code === 11000) console.warn('[auth] 迁移遇到重复键，已跳过部分记录');
      else throw e;
    }
    return result;
  }
}
