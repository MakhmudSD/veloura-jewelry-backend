import { BadRequestException } from '@nestjs/common';
import { MemberType } from '../../libs/enums/member.enum';
import type { MemberUpdate } from '../../libs/dto/member/member.update';

// Public onboarding permits shoppers and stores; only privileged management assigns other roles.
export function publicSignupRole(requested?: MemberType | null): MemberType {
  if (requested == null) return MemberType.USER;
  if (requested === MemberType.USER || requested === MemberType.STORE) return requested;
  throw new BadRequestException('Invalid account type for public registration');
}

// The shared DTO is also used by administrator management, so sanitize at the self-update boundary.
export function withoutSelfRoleChange(update: MemberUpdate): MemberUpdate {
  const safeUpdate = { ...update };
  delete safeUpdate.memberType;
  return safeUpdate;
}
