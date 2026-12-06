import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../../database/schemas/user.schema';
import { Favorite, FavoriteSchema } from '../../database/schemas/favorite.schema';
import { History, HistorySchema } from '../../database/schemas/history.schema';
import { Poem, PoemSchema } from '../../database/schemas/poem.schema';
import { Contribution, ContributionSchema } from '../../database/schemas/contribution.schema';
import { UsersService } from './users.service';
import { UsersController } from './users.controller';
import { FavoritesController } from './favorites.controller';
import { HistoriesController } from './histories.controller';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { WechatModule } from '../wechat/wechat.module';

/** 用户中心：资料 / 收藏 / 浏览记录。登录接入后 userId 改为 openid 派生的稳定 ID。 */
@Module({
  imports: [
    WechatModule,
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Favorite.name, schema: FavoriteSchema },
      { name: History.name, schema: HistorySchema },
      { name: Poem.name, schema: PoemSchema },
      { name: Contribution.name, schema: ContributionSchema },
    ]),
  ],
  controllers: [UsersController, FavoritesController, HistoriesController, AuthController],
  providers: [UsersService, AuthService],
  exports: [UsersService],
})
export class UsersModule {}
