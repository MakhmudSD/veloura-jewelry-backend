import { ClientSession, Connection } from 'mongoose';

// Explicit single transactional attempt. MongoDB may safely retry a commit;
// application code never repeats business work or silently falls back to
// non-atomic writes when transactions are unsupported.
export async function runOrderTransaction<T>(connection: Pick<Connection, 'startSession'>, work: (session: ClientSession) => Promise<T>): Promise<T> {
  const session = await connection.startSession();
  try {
    session.startTransaction({ readConcern: { level:'snapshot' }, writeConcern:{ w:'majority' }, maxCommitTimeMS: 5000 });
    const result = await work(session);
    await session.commitTransaction();
    return result;
  } catch (error) {
    if (session.inTransaction()) await session.abortTransaction().catch(() => {});
    throw error;
  } finally {
    await session.endSession().catch(() => {});
  }
}
