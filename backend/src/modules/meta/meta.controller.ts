import { Controller, Get, Header } from '@nestjs/common';
import { MetaService } from './meta.service';

/**
 * 字典与统计接口都极低频变动，加 HTTP 缓存头：
 * 小程序端第二次进入直接命中微信客户端缓存，省一次往返（真机约 100~300ms）。
 * health 必须实时，不加缓存。
 */
@Controller()
export class MetaController {
  constructor(private readonly service: MetaService) {}

  @Get('stats')
  @Header('Cache-Control', 'public, max-age=600')
  stats() { return this.service.stats(); }

  @Get('dynasties')
  @Header('Cache-Control', 'public, max-age=86400')
  dynasties() { return this.service.dynasties(); }

  @Get('types')
  @Header('Cache-Control', 'public, max-age=86400')
  types() { return this.service.types(); }

  @Get('health')
  health() { return this.service.health(); }
}
