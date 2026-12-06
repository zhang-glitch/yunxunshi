import { Body, Controller, Delete, Get, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { UsersService } from './users.service';

function uid(req: Request, q: any): string {
  const verified = (req as any) && (req as any).authUserId;
  return String(verified || (q && (q.user_id || q.userId)) || (req && req.headers['x-user-id']) || '');
}

@Controller('favorites')
export class FavoritesController {
  constructor(private readonly service: UsersService) {}

  /** 我的收藏列表：不传 page/page_size 时返回全量（镜像初始化），传了则分页 */
  @Get()
  list(@Req() req: Request, @Query() q: any) {
    return this.service.listFavorites(
      uid(req, q),
      q.page ? Number(q.page) : undefined,
      q.page_size ? Number(q.page_size) : undefined,
    );
  }

  /** 收藏一首诗（幂等） */
  @Post()
  add(@Req() req: Request, @Body() body: any, @Query() q: any) {
    return this.service.addFavorite(uid(req, q), body);
  }

  /** 取消收藏，poem_id 走 query */
  @Delete()
  remove(@Req() req: Request, @Query() q: any) {
    return this.service.removeFavorite(uid(req, q), String(q.poem_id || q.poemId || ''));
  }

  /** 本地 storage 批量迁移 */
  @Post('batch')
  batch(@Req() req: Request, @Body() body: any, @Query() q: any) {
    return this.service.batchFavorites(uid(req, q), (body && body.items) || []);
  }
}
