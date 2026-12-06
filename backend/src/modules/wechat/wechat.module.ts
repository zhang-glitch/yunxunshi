import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../../database/schemas/user.schema';
import { WechatService } from './wechat.service';

/** 微信服务端能力：access_token 维护 + 文本内容安全检测，供 UGC 提交与用户资料复用 */
@Module({
  imports: [MongooseModule.forFeature([{ name: User.name, schema: UserSchema }])],
  providers: [WechatService],
  exports: [WechatService],
})
export class WechatModule {}
