import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PlacesController } from './places.controller';
import { PlacesService } from './places.service';
import { Place, PlaceSchema } from '../../database/schemas/place.schema';
import { PoemPlace, PoemPlaceSchema } from '../../database/schemas/poem-place.schema';
import { Poem, PoemSchema } from '../../database/schemas/poem.schema';

@Module({
  imports: [MongooseModule.forFeature([
    { name: Place.name, schema: PlaceSchema },
    { name: PoemPlace.name, schema: PoemPlaceSchema },
    { name: Poem.name, schema: PoemSchema },
  ])],
  controllers: [PlacesController],
  providers: [PlacesService],
})
export class PlacesModule {}
