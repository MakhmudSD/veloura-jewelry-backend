import { Context, Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { Member } from '../../libs/dto/member/member';
import { MemberType, MemberStatus } from '../../libs/enums/member.enum';

function mayReadContact(member: Member, viewer?: Member | null): boolean {
  return (member.memberType === MemberType.STORE && member.memberStatus === MemberStatus.ACTIVE) // existing advertised business contact information
    || Boolean(viewer?._id && (
      viewer.memberType === MemberType.ADMIN || String(viewer._id) === String(member._id)
    ));
}

// Resolve at the Member type boundary, including nested author/store/follow
// results. Keep String! phone contract with an empty value for private records.
@Resolver(() => Member)
export class MemberPrivacyResolver {
  @ResolveField(() => String)
  memberPhone(@Parent() member: Member, @Context('req') req: { user?: Member }) {
    return mayReadContact(member, req?.user) ? member.memberPhone ?? '' : '';
  }

  @ResolveField(() => String, { nullable: true })
  accessToken(@Parent() member: Member, @Context('req') req: { user?: Member }) {
    return req?.user?._id && String(req.user._id) === String(member._id) ? member.accessToken ?? null : null;
  }

  @ResolveField(() => String, { nullable: true })
  memberAddress(@Parent() member: Member, @Context('req') req: { user?: Member }) {
    return mayReadContact(member, req?.user) ? member.memberAddress ?? null : null;
  }
}
