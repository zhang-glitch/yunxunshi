import { Controller, Get, Query } from '@nestjs/common';
import { SearchService } from './search.service';

@Controller('search')
export class SearchController {
  constructor(private readonly service: SearchService) {}

  /** q 无 3 字下限（第三方 API 的局限已消除）；field 支持 title/content/author */
  @Get()
  search(@Query() q: any) {
    return this.service.search(
      String(q.q || ''),
      String(q.field || ''),
      Number(q.page) || 1,
      Number(q.page_size) || 20,
    );
  }
}
