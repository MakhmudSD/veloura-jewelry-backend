import { BadRequestException } from '@nestjs/common';
import { MemberType } from '../../libs/enums/member.enum';
import { publicSignupRole, withoutSelfRoleChange } from './member-role-policy';

describe('public member role policy', () => {
  it('preserves shopper and store onboarding and defaults omitted roles to shopper', () => {
    expect(publicSignupRole()).toBe(MemberType.USER);
    expect(publicSignupRole(null)).toBe(MemberType.USER);
    expect(publicSignupRole(MemberType.USER)).toBe(MemberType.USER);
    expect(publicSignupRole(MemberType.STORE)).toBe(MemberType.STORE);
  });

  it('rejects administrator registration through public onboarding', () => {
    expect(() => publicSignupRole(MemberType.ADMIN)).toThrow(BadRequestException);
  });

  it('preserves ordinary profile changes without accepting a role change', () => {
    const update = { memberFullName: 'Example User', memberType: MemberType.ADMIN };
    expect(withoutSelfRoleChange(update)).toEqual({ memberFullName: 'Example User' });
    expect(update.memberType).toBe(MemberType.ADMIN);
  });
});
