import { Mutation, Resolver, Query, Args, Context } from '@nestjs/graphql';
import { MemberService } from './member.service';
import { BadRequestException, UseGuards } from '@nestjs/common';
import { StoreInquiry, LoginInput, MemberInput, MembersInquiry } from '../../libs/dto/member/member.input';
import { AuthGuard } from '../auth/guards/auth.guard';
import { AuthMember } from '../auth/decorators/authMember.decorator';
import { RolesGuard } from '../auth/guards/roles.guard';
import { MemberType } from '../../libs/enums/member.enum';
import { Roles } from '../auth/decorators/roles.decorator';
import { MemberUpdate } from '../../libs/dto/member/member.update';
import { ObjectId } from 'mongoose';
import { WithoutGuard } from '../auth/guards/without.guard';
import { createWriteStream } from 'fs';
import { GraphQLUpload, FileUpload } from 'graphql-upload';
import { shapeIntoMongoObjectId } from '../../libs/config';
import { safeUploadPath, validateUploadTarget } from './member-upload-policy';
import { Message } from '../../libs/enums/common.enum';
import { Member, Members } from '../../libs/dto/member/member';

@Resolver()
export class MemberResolver {
	constructor(private readonly memberService: MemberService) {}

	@Mutation(() => Member)
	public async signup(@Args('input') input: MemberInput, @Context('req') req: { user?: Member }): Promise<Member> {
		const member = await this.memberService.signup(input);
		req.user = member;
		return member;
	}

	@Mutation(() => Member)
	public async login(@Args('input') input: LoginInput, @Context('req') req: { user?: Member }): Promise<Member> {
		const member = await this.memberService.login(input);
		req.user = member;
		return member;
	}

	@UseGuards(AuthGuard)
	@Query(() => String)
	public async checkAuth(@AuthMember('memberNick') memberNick: string): Promise<String> {
		console.log('@Query: checkAuth');

		return `Hi ${memberNick}`;
	}

	@Roles(MemberType.STORE, MemberType.USER)
	@UseGuards(RolesGuard)
	@Query(() => String)
	public async checkAuthRoles(@AuthMember() authMember: Member): Promise<String> {
		console.log('@Query: checkAuthRoles');
		return `Hi ${authMember.memberNick}, this is you as ${authMember.memberType} with your ID of ${authMember._id}`;
	}

	// AUTHENTICATED ONLY
	@UseGuards(AuthGuard)
	@Mutation(() => Member)
	public async updateMember(
		@Args('input') input: MemberUpdate,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<Member> {
		console.log('Mutation: updateMember');
		delete input._id;
		return await this.memberService.updateMember(memberId, input);
	}

	@UseGuards(WithoutGuard)
	@Query(() => Member)
	public async getMember(@Args('memberId') input: string, @AuthMember('_id') memberId: ObjectId): Promise<Member> {
		console.log('Query: getMember');
		const targetId = shapeIntoMongoObjectId(input);
		return await this.memberService.getMember(memberId, targetId);
	}

	@UseGuards(WithoutGuard)
	@Query(() => Members)
	public async getStores(@Args('input') input: StoreInquiry, @AuthMember('_id') memberId: ObjectId): Promise<Members> {
		console.log('Query: getStores');
		return await this.memberService.getStores(memberId, input);
	}

	@UseGuards(AuthGuard)
	@Mutation(() => Member)
	public async likeTargetMember(
		@Args('memberId') input: string,
		@AuthMember('_id') memberId: ObjectId,
	): Promise<Member> {
		console.log('Mutation: likeTargetMember');
		const likeRefId = shapeIntoMongoObjectId(input);
		return await this.memberService.likeTargetMember(memberId, likeRefId);
	}
	/** ADMIN **/

	// Authorization: ADMIN
	@Roles(MemberType.ADMIN)
	@UseGuards(RolesGuard)
	@Query(() => Members)
	public async getAllMembersByAdmin(@Args('input') input: MembersInquiry): Promise<Members> {
		console.log('Mutation: getAllMembersByAdmin');
		return this.memberService.getAllMembersByAdmin(input);
	}

	// Authorization: ADMIN
	@Roles(MemberType.ADMIN)
	@UseGuards(RolesGuard)
	@Mutation(() => Member)
	public async updateMemberByAdmin(@Args('input') input: MemberUpdate): Promise<Member> {
		console.log('Mutation: updateMemberByAdmin');
		return this.memberService.updateMemberByAdmin(input);
	}

	/** UPLOADER **/

	@UseGuards(AuthGuard)
	@Mutation((returns) => String)
	public async imageUploader(
		@Args({ name: 'file', type: () => GraphQLUpload })
		{ createReadStream, filename, mimetype }: FileUpload,
		@Args('target') target: String,
	): Promise<string> {
		console.log('Mutation: imageUploader');

		if (!filename) throw new BadRequestException(Message.UPLOAD_FAILED);
		const url = safeUploadPath(target, mimetype);
		const stream = createReadStream();

		const result = await new Promise((resolve, reject) => {
			stream
				.pipe(createWriteStream(url))
				.on('finish', async () => resolve(true))
				.on('error', () => reject(false));
		});
		if (!result) throw new BadRequestException(Message.UPLOAD_FAILED);
		return url;
	}

	@UseGuards(AuthGuard)
	@Mutation((returns) => [String])
	public async imagesUploader(
		@Args('files', { type: () => [GraphQLUpload] }) files: Promise<FileUpload>[],
		@Args('target') target: String,
	): Promise<string[]> {
		console.log('Mutation: imagesUploader');

		if (!Array.isArray(files) || files.length < 1 || files.length > 10) throw new BadRequestException(Message.UPLOAD_FAILED);
		// Reject invalid directory before opening any streams.
		validateUploadTarget(target);
		const uploadedImages: string[] = [];

		const promisedList = files.map(async (img: Promise<FileUpload>, index: number): Promise<void> => {
			try {
				const { filename, mimetype, encoding, createReadStream } = await img;

				const url = safeUploadPath(target, mimetype);
				const stream = createReadStream();

				const result = await new Promise((resolve, reject) => {
					stream
						.pipe(createWriteStream(url))
						.on('finish', () => resolve(true))
						.on('error', () => reject(false));
				});

				if (!result) throw new BadRequestException(Message.UPLOAD_FAILED);

				uploadedImages[index] = url;
			} catch (err) {
				console.log('Error, file missing!');
			}
		});

		await Promise.all(promisedList);
		return uploadedImages;
	}
}
