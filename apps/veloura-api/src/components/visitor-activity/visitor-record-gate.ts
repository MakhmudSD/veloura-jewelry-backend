import * as express from 'express';
import { RequestHandler } from 'express';
const parse = express.json({ limit:'2kb' });
// Limit both ordinary and chunked JSON; never allow the default URL-encoded parser
// to swallow a larger or alternate body. Reject at transport before any DB work.
export const visitorRecordGate: RequestHandler = (req,res,next) => {
  if (req.method !== 'POST') return next();
  if (typeof req.headers['content-type'] !== 'string' || !/^application\/json(?:;|$)/i.test(req.headers['content-type'])) {
    res.status(415).end(); return;
  }
  parse(req,res,next);
};
