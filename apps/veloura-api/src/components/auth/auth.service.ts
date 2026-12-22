import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import * as bcrypt from 'bcryptjs';
import { Member } from '../../libs/dto/member/member';
import { T } from '../../libs/types/common';
import { MemberStatus, MemberType } from '../../libs/enums/member.enum';
import { shapeIntoMongoObjectId } from '../../libs/config';
import { Message } from '../../libs/enums/common.enum';

@Injectable()
export class AuthService {
  constructor(private jwtService: JwtService, @InjectModel('Member') private readonly memberModel: Model<Member>) {}

  public async hashPassword(memberPassword: string): Promise<string> {
    const salt = await bcrypt.genSalt();
    return await bcrypt.hash(memberPassword, salt);
  }

  public async comparePasswords(password: string, hashedPassword: string): Promise<boolean> {
    return await bcrypt.compare(password, hashedPassword);
  }

  public async createToken(member: Member): Promise<string> {
    const payload: T = {};
    Object.keys(member['_doc'] ? member['_doc'] : member).map((key) => {
      payload[key] = member[key];
    });
    delete payload.memberPassword;
    delete payload.accessToken;
    delete payload.authorization;
    return this.jwtService.signAsync(payload);
  }

  // A valid signed token establishes identity, not current account status or privileges.
  public async verifyToken(token: string): Promise<Member> {
    return (await this.verifySessionToken(token)).member;
  }

  public async verifySessionToken(token: string): Promise<{ member: Member; expiresAt: number }> {
    let claims: { _id?: unknown; exp?: unknown };
    try {
      claims = await this.jwtService.verifyAsync(token, { algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException(Message.NOT_AUTHENTICATED);
    }
    if (typeof claims?._id !== 'string' || !/^[a-fA-F0-9]{24}$/.test(claims._id)
        || typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)
        || claims.exp <= Date.now() / 1000) {
      throw new UnauthorizedException(Message.NOT_AUTHENTICATED);
    }
    return { member: await this.verifyActiveMember(claims._id), expiresAt: claims.exp * 1000 };
  }

  public async verifyActiveMember(memberId: string): Promise<Member> {
    if (!/^[a-fA-F0-9]{24}$/.test(memberId)) throw new UnauthorizedException(Message.NOT_AUTHENTICATED);
    const member = await this.memberModel.findOne({
      _id: shapeIntoMongoObjectId(memberId),
      memberStatus: MemberStatus.ACTIVE,
    }).select('_id memberStatus memberType memberNick').lean().exec();
    if (!member || member.memberStatus !== MemberStatus.ACTIVE || !Object.values(MemberType).includes(member.memberType)) {
      throw new UnauthorizedException(Message.NOT_AUTHENTICATED);
    }
    return member as Member;
  }
}
