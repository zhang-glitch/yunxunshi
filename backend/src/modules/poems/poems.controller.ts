import { Controller, Get, Param, Query, NotFoundException } from '@nestjs/common';
import { PoemsService } from './poems.service';

@Controller('poems')
export class PoemsController {
  constructor(private readonly service: PoemsService) {}

  @Get()
  list(@Query() q: any) {
    return this.service.list({
      page: q.page,
      pageSize: q.page_size || q.pageSize,
      dynasty: q.dynasty,
      author: q.author,
      type: q.type,
      char: q.char,
      hasContent: String(q.has_content) === 'true' || String(q.hasContent) === 'true',
    });
  }

  @Get('random')
  random(@Query() q: any) {
    return this.service.random({
      count: q.count,
      author: q.author,
      dynasty: q.dynasty,
      type: q.type,
      char: q.char,
      // pool=famous 时只从课本高频名篇（hasContent:true，4587 首，全部带译文或赏析）抽
      pool: q.pool,
      // with_total=true 时返回 {list,total}，飞花令用它一次请求同时拿列表与总数
      withTotal: String(q.with_total) === 'true' || String(q.withTotal) === 'true',
    });
  }

  @Get(':id')
  async detail(@Param('id') id: string) {
    const poem = await this.service.detail(id);
    if (!poem) throw new NotFoundException('诗词不存在');
    return poem;
  }
}
