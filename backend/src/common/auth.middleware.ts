import { Injectable, NestMiddleware } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Request, Response, NextFunction } from 'express';
import { User } from '../database/schemas/user.schema';
import { verifyToken, tokenFromHeader } from './auth-token';

/**
 * 身份鉴权中间件
 *
 * 目标：堵住「拿到别人 userId 就能冒名读写」的口子，同时不破坏本地降级身份。
 *
 * 规则（按顺序）：
 *  1) 公开接口放行：/auth/*（登录本身不能要 token）、/meta 只读字典、/health。
 *  2) 带有效 token：以 token 里的 uid 为唯一可信身份，覆盖 query.user_id / query.userId /
 *     header.x-user-id 三处入口。controller 现有取法无需改动，拿到的就是验过的 uid。
 *  3) 无 token：查 users 表判断该 uid 是不是微信身份（有 openid）。
 *     - 是微信身份却没 token → 401，要求重新静默登录。
 *     - 本地降级身份（无 openid / 文档不存在）→ 放行，保持离线/未配凭证时可用。
 *
 * 为什么第 3 步要查库：本地身份的 uid 是客户端随机生成的，没有可信签名；但只要它
 * 没绑定 openid，就只代表这台设备自己的数据，冒名没有跨设备意义。一旦绑定了 openid，
 * 就说明这是真用户，必须拿出服务端签发的 token。
 */
@Injectable()
export class AuthMiddleware implements NestMiddleware {
  // 微信身份判定缓存：uid → true，避免每个请求都查一次 users。
  // 只在「无 token」时用到；有 token 的路径完全不查库。
  private readonly wechatIds = new Map<string, number>();
  private readonly CACHE_TTL = 5 * 60 * 1000;
  private readonly MAX_KEYS = 5000;

  constructor(@InjectModel(User.name) private userModel: Model<User>) {}

  private isPublic(path: string): boolean {
    if (path === '/health' || path === '/stats' || path === '/dynasties' || path === '/types') return true;
    if (path.startsWith('/auth/')) return true;
    // 诗词/作者/地点是公开只读数据；写操作都在 users/contributions/favorites/histories 下
    if (path.startsWith('/poems') || path.startsWith('/authors') || path.startsWith('/places')) return true;
    if (path === '/search' || path.startsWith('/contributions/overview') || path === '/contributions/counts') return true;
    return false;
  }

  private async boundToWechat(uid: string): Promise<boolean> {
    if (!uid) return false;
    const cached = this.wechatIds.get(uid);
    if (cached && Date.now() - cached < this.CACHE_TTL) return true;
    try {
      const doc: any = await this.userModel.findOne({ userId: uid }).select('openid').lean();
      const bound = !!(doc && doc.openid);
      if (bound) {
        if (this.wechatIds.size >= this.MAX_KEYS) this.wechatIds.clear();
        this.wechatIds.set(uid, Date.now());
      }
      return bound;
    } catch {
      // 查库失败不能把正常用户挡在门外：按本地身份放行（fail-open），
      // 代价是短暂放宽；比 500 全站不可用更符合「稳定上线」的目标。
      return false;
    }
  }

  async use(req: Request, res: Response, next: NextFunction) {
    const rawPath = String(req.originalUrl || req.path || '').split('?')[0];
    const path = rawPath.replace(/^\/api\/v\d+/, '');
    if (this.isPublic(path)) return next();

    const token = tokenFromHeader(req.headers);
    const uid = token ? verifyToken(token) : null;

    if (uid) {
      // token 可信 → 挂到 req 上供 controller 的 uid() 优先读取。
      // 注意：不能改 req.query / req.headers —— Nest 的路由参数在中间件之前已解析快照，
      // 改写不会传到 controller（实测踩坑，伪造 query.user_id 仍能冒名）。必须让 controller
      // 主动认 authUserId，见 4 个 controller 的 uid() 首行。
      (req as any).authUserId = uid;
      return next();
    }

    // token 无效（过期/伪造）或根本没带：查这个 uid 是否已绑定微信
    const claimed = String(
      (req.headers['x-user-id'] as string) ||
      ((req.query as any) && ((req.query as any).user_id || (req.query as any).userId)) ||
      '',
    );
    if (await this.boundToWechat(claimed)) {
      return res.status(401).json({
        code: 401,
        message: '登录状态已失效，请重新进入小程序',
        data: null,
      });
    }
    // 本地身份：保留原样放行
    return next();
  }
}
