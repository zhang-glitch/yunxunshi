import { Body, Controller, Get, Post } from '@nestjs/common';
import { AuthService } from './auth.service';

@Controller('auth')
export class AuthController {
  constructor(private readonly service: AuthService) {}

  /** 前端静默登录：code 换 openid，返回稳定 userId；legacyUserId 用于一次性归属迁移 */
  @Post('login')
  login(@Body() body: any) {
    const b = body || {};
    return this.service.login(String(b.code || ''), String(b.legacyUserId || b.legacy_id || ''));
  }

  /** 凭证是否配好，前端可据此提示（不暴露任何密钥） */
  @Get('config')
  config() {
    return { configured: this.service.isConfigured() };
  }
}
