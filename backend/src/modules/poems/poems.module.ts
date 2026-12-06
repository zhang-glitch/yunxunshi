import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { PoemsController } from './poems.controller';
import { PoemsService } from './poems.service';
import { Poem, PoemSchema } from '../../database/schemas/poem.schema';
import { Author, AuthorSchema } from '../../database/schemas/author.schema';
import { Place, PlaceSchema } from '../../database/schemas/place.schema';
import { PoemPlace, PoemPlaceSchema } from '../../database/schemas/poem-place.schema';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Poem.name, schema: PoemSchema },
      { name: Author.name, schema: AuthorSchema },
      { name: Place.name, schema: PlaceSchema },
      { name: PoemPlace.name, schema: PoemPlaceSchema },
    ]),
  ],
  controllers: [PoemsController],
  providers: [PoemsService],
  exports: [PoemsService],
})
export class PoemsModule {}
