import { Module } from '@nestjs/common';
import { AuthService } from './auth.service';
import { HttpModule } from '@nestjs/axios';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import MemberSchema from '../../schemas/Member.model';

@Module({
  imports: [
    HttpModule,
    MongooseModule.forFeature([{ name: 'Member', schema: MemberSchema }]),
    JwtModule.registerAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (config: ConfigService) => {
        const secret = config.get<string>('SECRET_TOKEN');
        if (!secret?.trim() || secret === 'undefined' || secret === 'null') {
          throw new Error('SECRET_TOKEN must be configured');
        }
        return { secret, signOptions: { expiresIn: '7d', algorithm: 'HS256' } };
      },
    }),
  ],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
