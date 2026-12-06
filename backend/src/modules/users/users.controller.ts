import { Body, Controller, Get, Patch, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { UsersService } from './users.service';

/** 兼容 contributions 的取 uid 方式：query.user_id / query.userId / header.x-user-id */
function uid(req: Request, q: any): string {
  // 鉴权中间件验过 token 后会挂 authUserId，它是唯一可信身份，必须最优先。
  // 其余来源只是「本地降级身份」的兜底；不这样做的话 query 里的明文 userId 可绕过 token。
  const verified = (req as any) && (req as any).authUserId;
  return String(verified || (q && (q.user_id || q.userId)) || (req && req.headers['x-user-id']) || '');
}

@Controller('users')
export class UsersController {
  constructor(private readonly service: UsersService) {}

  /**
   * App 启动聚合：一次返回资料 + 统计 + 全量收藏 + 最近 50 条浏览。
   * 替代原来启动时的 /users/me + /favorites + /histories 三个并行请求。
   */
  @Get('bootstrap')
  bootstrap(@Req() req: Request, @Query() q: any) {
    return this.service.bootstrap(uid(req, q));
  }

  /** 朝代足迹：收藏 + 浏览全量按 poemId 去重后按朝代聚合，后端算好，朝代名已归一到简体 */
  @Get('footprint')
  footprint(@Req() req: Request, @Query() q: any) {
    return this.service.footprint(uid(req, q));
  }

  /** 我的资料 + 统计（收藏数 / 浏览数），首次访问自动建档 */
  @Get('me')
  me(@Req() req: Request, @Query() q: any) {
    return this.service.me(uid(req, q));
  }

  /** 更新署名 / 头像 / 注音 / 最近用诗人 */
  @Patch('me')
  update(@Req() req: Request, @Body() body: any, @Query() q: any) {
    return this.service.updateMe(uid(req, q), body);
  }
}
