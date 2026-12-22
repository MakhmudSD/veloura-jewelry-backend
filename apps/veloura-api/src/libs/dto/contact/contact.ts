// src/contact/dto/create-contact.input.ts
import { Field, InputType, ObjectType } from '@nestjs/graphql';
import { Types } from 'mongoose';
import { IsEmail, IsString, Length } from 'class-validator';

@InputType()
export class CreateContactInput {
  @Field()
  @IsString()
  @Length(1, 100)
  name: string;

  @Field()
  @IsEmail()
  @Length(3, 254)
  email: string;

  @Field()
  @IsString()
  @Length(1, 200)
  subject: string;

  @Field()
  @IsString()
  @Length(1, 4000)
  message: string;

  @Field(() => Date, { nullable: true })
  createdAt?: Date;

    // Optional: explicitly declare _id to override 'unknown'
    _id: Types.ObjectId;

}

