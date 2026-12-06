/**
 * @tsootr/core/internal: plumbing shared by the framework's own packages (kernels, the database transaction, the test
 * kit). Not for app code, which receives a `Context` explicitly (RFC 0001 §6). It may change in any release.
 */
export {
  type Ambient,
  afterCommit,
  currentApp,
  currentContext,
  runInContext,
  setTestContext,
  type TransactionHooks,
} from './context'
