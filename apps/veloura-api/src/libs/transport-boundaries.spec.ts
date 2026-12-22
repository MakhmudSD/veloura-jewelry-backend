import * as express from 'express';
import * as request from 'supertest';
import { buildSchema, parse, specifiedRules, validate } from 'graphql';
import { createOriginPolicy, graphqlRequestGate } from './api-origin-policy';
import { GRAPHQL_BUDGET, graphqlRequestBudget } from './graphql-request-budget';
import { BoardArticleService } from '../components/board-article/board-article.service';
import { CommentService } from '../components/comment/comment.service';
import { FollowService } from '../components/follow/follow.service';
import { NoticeService } from '../components/notice/notice.service';
import { LikeService } from '../components/like/like.service';
import { ViewService } from '../components/view/views.service';
import { BadRequestException } from '@nestjs/common';

const production = 'https://veloura-next-bay.vercel.app';
const allowed = createOriginPolicy({ NODE_ENV: 'production', CORS_ORIGINS: production + ', http://localhost:3000' });

describe('browser origins and transport limits', () => {
  it('accepts configured origins, no-Origin clients and the exact project/team deployment hosts', () => {
    for (const origin of [production, 'http://localhost:3000', undefined, 'https://veloura-next-cdkornssr-makhmudsds-projects.vercel.app', 'https://veloura-next-git-review-fix-makhmudsds-projects.vercel.app']) {
      expect(allowed(origin)).toBe(true);
    }
    const explicit = createOriginPolicy({ NODE_ENV:'production', CORS_ORIGINS:'https://another-approved.example' });
    expect(explicit('https://another-approved.example')).toBe(true);
    expect(explicit('https://veloura-next-cdkornssr-makhmudsds-projects.vercel.app')).toBe(false);
  });

  it.each(['null', 'https://evil.vercel.app', production + '.evil.example', production + '/path', 'https://veloura-next-cdkornssr-other-projects.vercel.app', 'http://veloura-next-cdkornssr-makhmudsds-projects.vercel.app', 'https://veloura-next-cdkornssr-makhmudsds-projects.vercel.app.evil.example', 'https://user@veloura-next-bay.vercel.app', 'http://localhost:4000'])('denies unconfigured browser origin %s', origin => {
    expect(allowed(origin)).toBe(false);
  });

  it('fails closed to browser Origins if the production allowlist is absent', () => {
    const prod = createOriginPolicy({ NODE_ENV: 'production' });
    expect(prod(production)).toBe(false);
    expect(prod(undefined)).toBe(true);
    expect(createOriginPolicy({ NODE_ENV: 'development' })('http://localhost:3000')).toBe(true);
  });

  it('rejects a cross-origin mutation before the downstream handler but preserves trusted multipart and no-Origin calls', async () => {
    const app = express();
    const invoked = jest.fn();
    app.use('/graphql',graphqlRequestGate(allowed));
    app.post('/graphql', (_req,res) => { invoked(); res.sendStatus(200); });
    await request(app).post('/graphql').set('Origin', 'https://evil.example').set('Content-Type','multipart/form-data; boundary=x').send('--x--').expect(403);
    expect(invoked).not.toHaveBeenCalled();
    await request(app).post('/graphql').set('Origin', production).set('Content-Type','multipart/form-data; boundary=x').send('--x--').expect(200);
    await request(app).post('/graphql').send({ query: '{ count }' }).expect(200);
    await request(app).post('/graphql').set('Origin', production).set('Content-Type','application/json').send('x'.repeat(129*1024)).expect(413);
    expect(invoked).toHaveBeenCalledTimes(2);
    // Express route matching is case-insensitive/non-strict by default.
    for(const pathname of ['/GraphQL','/graphql/','/GraphQL/']){
      await request(app).post(pathname).set('Origin',production).send({query:'{ count }'}).expect(200);
      await request(app).post(pathname).set('Origin','https://evil.example').send({query:'{ count }'}).expect(403);
    }
    for(const pathname of ['/gr%61phql','/%67raphql','/graphql%2F']){
      const trusted=await request(app).post(pathname).set('Origin',production).send({query:'{ count }'});
      expect([200,404]).toContain(trusted.status);
      const untrusted=await request(app).post(pathname).set('Origin','https://evil.example').send({query:'{ count }'});
      expect(untrusted.status).toBe(trusted.status===200?403:404);
    }

  });
});

describe('expanded GraphQL budget', () => {
  const schema = buildSchema('type Query { node: Node, count: Int } type Node { value: Int, next: Node }');
  function validateQuery(query: string) {
    return validate(schema, parse(query, { maxTokens: GRAPHQL_BUDGET.parsedTokens }), [...specifiedRules, graphqlRequestBudget]);
  }
  const denied = (query: string) => expect(validateQuery(query).some(e => e.message === 'GraphQL request exceeds allowed complexity')).toBe(true);

  it('allows a normal storefront-shaped operation and nested fragment reuse', () => {
    expect(validateQuery('query Catalog { node { ...NodeFields next { ...NodeFields } } count } fragment NodeFields on Node { value }')).toEqual([]);
  });
  it('rejects oversized query bodies, too many operations, root fields and deeply nested selections', () => {
    denied('{ count } #' + 'x'.repeat(GRAPHQL_BUDGET.queryBytes));
    denied(Array.from({length:6},(_,i)=> 'query Q'+i+'{ count }').join('\n'));
    denied('{ '+Array.from({length:11},(_,i)=>'a'+i+':count').join(' ')+' }');
    denied('{ node { '+ 'next { '.repeat(9) + 'value' + ' }'.repeat(9) + ' } }');
    expect(validateQuery('{ node { '+'next { '.repeat(8)+'value'+' }'.repeat(8)+' } }')).toEqual([]);
  });
  it('rejects expanded fragments and aliases, including cycles without unbounded expansion', () => {
    denied('{ node { '+Array.from({length:26},(_,i)=>'a'+i+':value').join(' ')+' } }');
    denied('{ node { '+Array.from({length:251},()=> 'value').join(' ')+' } }');
    // Small document; expansion exceeds limit by repeated fragment use.
    denied('{ node { ...A } } fragment A on Node { '+Array(30).fill('...B').join(' ')+' } fragment B on Node { '+Array(10).fill('value').join(' ')+' }');
    denied('{ node { ...A } } fragment A on Node { ...A }');
  });
  it('limits parsed tokens before the validation walk', () => {
    expect(() => parse('{ '+Array(GRAPHQL_BUDGET.parsedTokens+1).fill('count').join(' ')+' }', { maxTokens: GRAPHQL_BUDGET.parsedTokens })).toThrow();
  });
});

describe('remaining paginated model methods', () => {
  it.each([
    [BoardArticleService.prototype.getBoardArticles, [null]],
    [BoardArticleService.prototype.getAllBoardArticlesByAdmin, [null]],
    [CommentService.prototype.getComments, [null]],
    [FollowService.prototype.getMemberFollowings, [null]],
    [FollowService.prototype.getMemberFollowers, [null]],
    [NoticeService.prototype.getNotices, []],
    [LikeService.prototype.getFavoriteProducts, [null]],
    [ViewService.prototype.getVisitedProducts, [null]],
  ])('rejects invalid pagination before any model access', async (method: Function, args: any[]) => {
    // No model is present; a query would crash instead of returning the expected controlled error.
    await expect(method.call({},...args,{page:1,limit:101})).rejects.toBeInstanceOf(BadRequestException);
  });
});
