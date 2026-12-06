import { Controller, Get, Param, Query, NotFoundException } from '@nestjs/common';
import { AuthorsService } from './authors.service';

@Controller('authors')
export class AuthorsController {
  constructor(private readonly service: AuthorsService) {}

  @Get()
  list(@Query() q: any) {
    return this.service.list(
      Number(q.page) || 1,
      Number(q.page_size) || 20,
      q.dynasty,
      q.q || q.keyword || q.name,
    );
  }

  @Get(':id')
  async detail(@Param('id') id: string) {
    const a = await this.service.detail(id);
    if (!a) throw new NotFoundException('诗人不存在');
    return a;
  }
}
