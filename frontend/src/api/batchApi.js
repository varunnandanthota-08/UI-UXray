/**
 * Facilitator Batch Evaluation API Service
 *
 * Supports durable backend batch processing queues and AI advisory pre-review.
 * Final submission grading requires human facilitator review and signoff.
 */
import { facilitatorApi } from './facilitatorApi';

export const batchApi = {
  getBatches: (params) => facilitatorApi.getBatches(params),
  getBatch: (batchId) => facilitatorApi.getBatch(batchId),
  createBatch: (batchData) => facilitatorApi.createBatch(batchData),
  updateBatch: (batchId, updates) => facilitatorApi.updateBatch(batchId, updates),
  processBatchItem: (batchId, submissionId, options) => facilitatorApi.processBatchItem(batchId, submissionId, options),
  startBatch: (batchId, options) => facilitatorApi.startBatch(batchId, options),
  getBatchProgress: (batchId) => facilitatorApi.getBatchProgress(batchId),
  pauseBatch: (batchId) => facilitatorApi.pauseBatch(batchId),
  resumeBatch: (batchId) => facilitatorApi.resumeBatch(batchId),
  retryBatch: (batchId, options) => facilitatorApi.retryBatch(batchId, options),
};

export default batchApi;
