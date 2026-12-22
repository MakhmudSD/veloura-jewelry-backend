import { ViewGroup } from '../../libs/enums/view.enum';
import { BadRequestException, Injectable, InternalServerErrorException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ViewService } from '../view/views.service';
import { MemberService } from '../member/member.service';
import { ProductStatus } from '../../libs/dto/product/product';
import { Direction, Message } from '../../libs/enums/common.enum';
import { Products, Product } from '../../libs/dto/product/product';
import { Model, ObjectId } from 'mongoose';
import { assertCatalogPagination, catalogSearchLiteral } from './catalog-search-policy';
import { StatisticModifier, T } from '../../libs/types/common';
import { ProductUpdate } from '../../libs/dto/product/product.update';
import * as moment from 'moment';
import { availableProductOptions, lookupAuthMemberLiked, lookupMember, shapeIntoMongoObjectId, toMongoDir } from '../../libs/config';
import {
	ProductInput,
	ProductsInquiry,
	StoreProductsInquiry,
	AllProductsInquiry,
	OrdinaryInquiry,
} from '../../libs/dto/product/product.input';
import { LikeService } from '../like/like.service';
import { LikeGroup } from '../../libs/enums/like.enum';
import { LikeInput } from '../../libs/dto/like/like.input';

@Injectable()
export class ProductService {
	constructor(
		@InjectModel('Product') private readonly productModel: Model<Product | null>,
		private readonly memberService: MemberService,
		private readonly viewService: ViewService,
		private readonly likeService: LikeService,
	) {}

	public async findById(id: ObjectId): Promise<Product | null> {
		return this.productModel.findById(id).exec();
	}

	public async createProduct(input: ProductInput): Promise<Product> {
		try {
			const result: any = await this.productModel.create(input);

			await this.memberService.memberStatsEditor({ _id: result.memberId, targetKey: 'memberProducts', modifier: 1 });
			return result;
		} catch (err) {
			console.log('ERROR on service Model of createProduct');
			throw new BadRequestException(Message.CREATE_FAILED);
		}
	}

	public async getProduct(memberId: ObjectId | null, productId: ObjectId): Promise<Product> {
		const search: T = {
			_id: productId,
			productStatus: ProductStatus.AVAILABLE,
		};

		const targetProduct: Product | null = await this.productModel.findOne(search).lean().exec();
		if (!targetProduct) throw new InternalServerErrorException(Message.NO_DATA_FOUND);

		if (memberId) {
			const viewInput = { memberId: memberId, viewRefId: productId, viewGroup: ViewGroup.PRODUCT };
			const newView = await this.viewService.recordView(viewInput);
			if (newView) {
				await this.productStatsEditor({ _id: productId, targetKey: 'productViews', modifier: 1 });
				targetProduct.productViews++;
			}
		}

		const likeInput = { memberId: memberId, likeRefId: productId, likeGroup: LikeGroup.PRODUCT };
		targetProduct.meLiked = await this.likeService.checkLikeExistence(likeInput as LikeInput);

		targetProduct.memberData = await this.memberService.getMember(null as any, targetProduct.memberId);
		return targetProduct;
	}

	// likeTargetProduct
	public async likeTargetProduct(memberId: ObjectId, likeRefId: ObjectId): Promise<Product> {
		const target: Product | null = await this.productModel.findOne({
			_id: likeRefId,
			productStatus: ProductStatus.AVAILABLE,
		});
		if (!target) throw new InternalServerErrorException(Message.NO_DATA_FOUND);

		const input: LikeInput = {
			memberId: memberId,
			likeRefId: likeRefId,
			likeGroup: LikeGroup.PRODUCT,
		};

		const modifier: number = await this.likeService.toggleLike(input);
		const result = await this.productStatsEditor({ _id: likeRefId, targetKey: 'productLikes', modifier: modifier });

		if (!result) throw new InternalServerErrorException(Message.SOMETHING_WENT_WRONG);
		return result;
	}

	// updateProduct
	public async updateProduct(memberId: ObjectId, input: ProductUpdate): Promise<Product> {
		const { productStatus } = input;
		if (productStatus === ProductStatus.SOLD) {
			input.soldAt = moment().toDate();
		}

		if (productStatus === ProductStatus.DELETE) {
			input.deletedAt = moment().toDate();
		}

		const search: T = {
			_id: input._id,
			memberId: memberId,
		};

		const result = await this.productModel.findOneAndUpdate(search, input, { new: true }).exec();
		if (!result) throw new InternalServerErrorException(Message.UPDATE_FAILED);

		if (input.soldAt || input.deletedAt) {
			await this.memberService.memberStatsEditor({
				_id: memberId,
				targetKey: 'memberProducts',
				modifier: -1,
			});
		}

		return result;
	}

	// getProducts
	public async getProducts(memberId: ObjectId, input: ProductsInquiry): Promise<Products> {
		assertCatalogPagination(input);
		const match: T = { productStatus: ProductStatus.AVAILABLE };
		if (input.search.brand) {
			const brand = catalogSearchLiteral(input.search.brand);
			match.$or = [
				{ productTitle: { $regex: brand, $options: 'i' } },
				{ productBrand: { $regex: brand, $options: 'i' } },
			];
		}

		const sort: T = { [input?.sort ?? 'createdAt']: toMongoDir(input?.direction) };

		this.shapeMatchQuery(match, input);

		const result = await this.productModel
			.aggregate([
				{ $match: match },
				{ $sort: sort },
				{
					$facet: {
						list: [
							{ $skip: (input.page - 1) * input.limit },
							{ $limit: input.limit },
							lookupAuthMemberLiked(memberId),
							lookupMember,
							{ $unwind: { path: '$memberData', preserveNullAndEmptyArrays: true } },
						],
						metaCounter: [{ $count: 'total' }],
					},
				},
			])
			.exec();

		if (!result) throw new InternalServerErrorException(Message.NO_DATA_FOUND);

		return result[0];
	}

	// getFavorites
	public async getFavorites(memberId: ObjectId, input: OrdinaryInquiry): Promise<Products> {
		assertCatalogPagination(input);
		return await this.likeService.getFavoriteProducts(memberId, input);
	}

	// getVisited
	public async getVisited(memberId: ObjectId, input: OrdinaryInquiry): Promise<Products> {
		assertCatalogPagination(input);
		return (await this, this.viewService.getVisitedProducts(memberId, input));
	}

	// getStoreProducts
	public async getStoreProducts(memberId: ObjectId, input: StoreProductsInquiry): Promise<Products> {
		assertCatalogPagination(input);
		const { productStatus } = input.search;
		if (productStatus === ProductStatus.DELETE) throw new InternalServerErrorException(Message.NOT_ALLOWED_REQUEST);

		const match: T = { memberId: memberId, productStatus: productStatus ?? { $ne: ProductStatus.DELETE } };

		const sort: T = { [input?.sort ?? 'createdAt']: toMongoDir(input?.direction) };

		const result = await this.productModel
			.aggregate([
				{ $match: match },
				{ $sort: sort },
				{
					$facet: {
						list: [
							{ $skip: (input.page - 1) * input.limit },
							{ $limit: input.limit },
							lookupMember,
							{ $unwind: { path: '$memberData', preserveNullAndEmptyArrays: true } },
						],
						metaCounter: [{ $count: 'total' }],
					},
				},
			])
			.exec();

		if (!result.length) throw new InternalServerErrorException(Message.NO_DATA_FOUND);

		return result[0];
	}

	/** ADMIN **/

	public async getAllProductsByAdmin(memberId: ObjectId, input: AllProductsInquiry): Promise<Products> {
		assertCatalogPagination(input);
		const { productStatus, productLocation } = input.search;
		const match: T = {};
		const sort: T = { [input?.sort ?? 'createdAt']: toMongoDir(input?.direction) };

		if (productStatus) match.productStatus = productStatus;

		if (productLocation?.length) {
			match.productLocation = { $in: productLocation };
		}

		const result = await this.productModel
			.aggregate([
				{ $match: match },
				{ $sort: sort },
				{
					$facet: {
						list: [
							{ $skip: (input.page - 1) * input.limit },
							{ $limit: input.limit },
							lookupAuthMemberLiked(memberId),
							lookupMember,
							{ $unwind: { path: '$memberData', preserveNullAndEmptyArrays: true } },
						],
						metaCounter: [{ $count: 'total' }],
					},
				},
			])
			.exec();

		if (!result.length) throw new InternalServerErrorException(Message.NO_DATA_FOUND);

		return result[0];
	}

	public async updateProductByAdmin(input: ProductUpdate): Promise<Product> {
		let { productStatus, soldAt, deletedAt } = input;

		const search: T = {
			_id: input._id,
			productStatus: ProductStatus.AVAILABLE,
		};

		if (productStatus === ProductStatus.SOLD) {
			input.soldAt = moment().toDate();
		}
		if (productStatus === ProductStatus.DELETE) {
			input.deletedAt = moment().toDate();
		}

		const result = await this.productModel.findOneAndUpdate(search, input, { new: true }).exec();
		if (!result) throw new InternalServerErrorException(Message.UPDATE_FAILED);

		if (soldAt || deletedAt) {
			await this.memberService.memberStatsEditor({
				_id: result.memberId,
				targetKey: 'memberProducts',
				modifier: -1,
			});
		}

		return result;
	}

	public async removeProductByAdmin(productId: ObjectId): Promise<Product> {
		const search: T = {
			_id: productId,
			productStatus: ProductStatus.DELETE,
		};
		const result = await this.productModel.findOneAndDelete(search).exec();
		if (!result) throw new InternalServerErrorException(Message.REMOVE_FAILED);

		return result;
	}

	/** PRIVATES **/
	private shapeMatchQuery(match: T, input: ProductsInquiry): void {
		const search = input.search;
		if (!search) return;

		const {
			memberId,
			locationList,
			categoryList,
			materialList,
			colorList,
			originList,
			genderList,
			pricesRange,
			dateRange,
			options,
			text,
		} = input.search;

		if (memberId) {
			match.memberId = shapeIntoMongoObjectId(memberId);
		}

		if (locationList && locationList.length) {
			match.productLocation = { $in: locationList };
		}

		if (categoryList && categoryList.length) {
			match.productCategory = { $in: categoryList };
		}

		if (materialList && materialList.length) {
			match.productMaterial = { $in: materialList };
		}

		if (genderList && genderList.length) {
			match.productGender = { $in: genderList };
		}

		if (colorList && colorList.length) {
			match.productColor = colorList;
		}

		if (originList && originList.length) {
			match.productOrigin = originList;
		}

		if (pricesRange) {
			match.productPrice = {
				$gte: pricesRange.start,
				$lte: pricesRange.end,
			};
		}

		if (dateRange) {
			match.createdAt = {
				$gte: dateRange.start,
				$lte: dateRange.end,
			};
		}

		if (text) {
			match.productTitle = {
				$regex: new RegExp(catalogSearchLiteral(text), 'i'),
			};
		}
		if (options && (options.length > availableProductOptions.length || options.some(key => !availableProductOptions.includes(key)))) {
			throw new BadRequestException('Invalid product options');
		}
		const ors = options?.map((key) => ({ [key]: true })) || [];
		if (ors.length > 0) {
			if (match.$or) {
				match.$and = [{ $or: match.$or }, { $or: ors }];
				delete match.$or;
			} else {
				match.$or = ors;
			}
		}
	}

	public async productStatsEditor(input: StatisticModifier): Promise<Product | null> {
		const { _id, targetKey, modifier } = input;
		const updated = await this.productModel
			.findByIdAndUpdate(_id, { $inc: { [targetKey]: modifier } }, { new: true })
			.lean()
			.exec();

		return updated as Product | null;
	}
}
