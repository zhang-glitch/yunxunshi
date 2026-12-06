import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Contribution, ContributionSchema } from '../../database/schemas/contribution.schema';
import { Place, PlaceSchema } from '../../database/schemas/place.schema';
import { PoemPlace, PoemPlaceSchema } from '../../database/schemas/poem-place.schema';
import { Poem, PoemSchema } from '../../database/schemas/poem.schema';
import { ContributionsController } from './contributions.controller';
import { ContributionsService } from './contributions.service';
import { GeoService } from './geo.service';
import { WechatModule } from '../wechat/wechat.module';

@Module({
  imports: [
    WechatModule,
    MongooseModule.forFeature([
      { name: Contribution.name, schema: ContributionSchema },
      { name: Place.name, schema: PlaceSchema },
      { name: PoemPlace.name, schema: PoemPlaceSchema },
      { name: Poem.name, schema: PoemSchema },
    ]),
  ],
  controllers: [ContributionsController],
  providers: [ContributionsService, GeoService],
  exports: [ContributionsService],
})
export class ContributionsModule {}
