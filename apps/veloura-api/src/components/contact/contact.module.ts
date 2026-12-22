// src/contact/contact.module.ts
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ContactService } from './contact.service';
import { ContactResolver } from './contact.resolver';
import { Contact, ContactSchema } from '../../schemas/Contact.schema';
import { NotificationModule } from '../notification/notification.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  imports: [MongooseModule.forFeature([{ name: Contact.name, schema: ContactSchema }]), 
    NotificationModule, AuthModule],
  providers: [ContactService, ContactResolver],
  exports: [ContactService, MongooseModule],
})
export class ContactModule {}
