import { Controller, Get, Param, Query } from '@nestjs/common';
import { PlacesService } from './places.service';

@Controller('places')
export class PlacesController {
  constructor(private readonly service: PlacesService) {}

  @Get()
  list(@Query() q: any) {
    return this.service.list(q.poem_id || undefined, q.city);
  }

  // 注意：必须声明在 :id/poems 之前，否则 all/poems 会被当成 id='all'
  @Get('all/poems')
  allPoems(@Query() q: any) {
    return this.service.allPoems(Number(q.page) || 1, Number(q.page_size) || 20);
  }

  @Get(':id/poems')
  poems(@Param('id') id: string, @Query() q: any) {
    return this.service.poems(id, Number(q.page) || 1, Number(q.page_size) || 20);
  }
}
