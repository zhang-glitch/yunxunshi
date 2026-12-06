import { Body, Controller, Delete, Get, Param, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { ContributionsService } from './contributions.service';

@Controller('contributions')
export class ContributionsController {
  constructor(private readonly service: ContributionsService) {}

  private uid(req: Request, q: any): string {
    const verified = (req as any) && (req as any).authUserId;
    return String(verified || (q && (q.user_id || q.userId)) || (req.headers['x-user-id'] as string) || '');
  }

  /** 详情页聚合：只读 UGC 的条数与 top2；带 uid 才能回显当前用户的点赞/收藏状态 */
  @Get('overview')
  overview(@Req() req: Request, @Query() q: any) {
    // Express/Nest 已解码过 query，不能二次 decodeURIComponent（含 % 的参数会抛 500）
    return this.service.overview(q.poem_id || '', this.uid(req, q));
  }

  /** 我的补充：不传 page/page_size 返回全量（入口计数），传了则分页；section 按模块筛选 */
  @Get('mine')
  mine(@Req() req: Request, @Query() q: any) {
    return this.service.mine(
      this.uid(req, q),
      q.type === 'fav' || q.type === 'liked' ? q.type : 'contrib',
      q.page ? Number(q.page) : undefined,
      q.page_size ? Number(q.page_size) : undefined,
      q.section || undefined,
    );
  }

  /** 「我的」页聚合计数：1 个请求取回三类补充条数，替代原来的 3 次 mineCount */
  @Get('counts')
  counts(@Req() req: Request, @Query() q: any) {
    return this.service.counts(this.uid(req, q));
  }

  @Get()
  list(@Req() req: Request, @Query() q: any) {
    return this.service.list(
      q.poem_id || '',
      q.section || '',
      Number(q.page) || 1,
      Number(q.page_size) || 20,
      this.uid(req, q),
    );
  }

  @Post()
  submit(@Body() body: any, @Req() req: Request) {
    return this.service.submit(body, this.uid(req, {}) || undefined);
  }

  // 身份只信 header，与 submit 口径一致。原来 body.user_id 优先 → 任意人可冒名点赞/收藏。
  // 前端两个字段都发，去掉 body 分支不影响正常调用。
  @Post(':id/like')
  like(@Req() req: Request, @Param('id') id: string) {
    return this.service.toggleLike(id, this.uid(req, {}), true);
  }

  @Delete(':id/like')
  unlike(@Req() req: Request, @Param('id') id: string, @Query() q: any) {
    return this.service.toggleLike(id, this.uid(req, q), false);
  }

  @Post(':id/favorite')
  fav(@Req() req: Request, @Param('id') id: string) {
    return this.service.toggleFav(id, this.uid(req, {}), true);
  }

  @Delete(':id/favorite')
  unfav(@Req() req: Request, @Param('id') id: string, @Query() q: any) {
    return this.service.toggleFav(id, this.uid(req, q), false);
  }
}
