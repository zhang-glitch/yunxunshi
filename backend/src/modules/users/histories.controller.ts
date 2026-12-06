import { Body, Controller, Delete, Get, Post, Query, Req } from '@nestjs/common';
import { Request } from 'express';
import { UsersService } from './users.service';

function uid(req: Request, q: any): string {
  const verified = (req as any) && (req as any).authUserId;
  return String(verified || (q && (q.user_id || q.userId)) || (req && req.headers['x-user-id']) || '');
}

@Controller('histories')
export class HistoriesController {
  constructor(private readonly service: UsersService) {}

  /**
   * 浏览列表：传 page/page_size 时分页（无 50 条上限，独立列表页用）；
   * 不传则返回最近 50 条（App 启动填充内存镜像用）。total 恒为全量数。
   */
  @Get()
  list(@Req() req: Request, @Query() q: any) {
    return this.service.listHistories(
      uid(req, q),
      q.page ? Number(q.page) : undefined,
      q.page_size ? Number(q.page_size) : undefined,
    );
  }

  /** 记录浏览（按诗去重，只更新 viewedAt） */
  @Post()
  add(@Req() req: Request, @Body() body: any, @Query() q: any) {
    return this.service.addHistory(uid(req, q), body);
  }

  /** 删除单条浏览记录 */
  @Delete()
  remove(@Req() req: Request, @Query() q: any) {
    return this.service.removeHistory(uid(req, q), String(q.poem_id || q.poemId || ''));
  }

  /** 清空当前用户全部浏览记录 */
  @Delete('all')
  clear(@Req() req: Request, @Query() q: any) {
    return this.service.clearHistories(uid(req, q));
  }

  /** 本地 storage 批量迁移 */
  @Post('batch')
  batch(@Req() req: Request, @Body() body: any, @Query() q: any) {
    return this.service.batchHistories(uid(req, q), (body && body.items) || []);
  }
}
