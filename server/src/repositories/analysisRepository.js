/**
 * CompIntel AI - Multi-Agent Analysis Run Repository (PostgreSQL via Prisma)
 */

import { getPrismaClient, wrapDatabaseError } from '../db/prismaClient.js';

export const analysisRepository = {
  async createAnalysisRun({ competitorId, objective, scope = 'full', forceFreshResearch = false }) {
    try {
      const prisma = getPrismaClient();
      return await prisma.intelligenceAnalysisRun.create({
        data: {
          competitorId,
          objective,
          scope,
          forceFreshResearch: Boolean(forceFreshResearch),
          status: 'running'
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to create intelligence analysis run.');
    }
  },

  async recordAgentExecution(record) {
    try {
      const prisma = getPrismaClient();
      return await prisma.agentExecutionRecord.create({
        data: {
          analysisRunId: record.analysisRunId,
          competitorId: record.competitorId,
          agentName: record.agentName,
          executionOrder: Number(record.executionOrder || 0),
          status: record.status,
          attemptCount: Number(record.attemptCount || 1),
          durationMs: Number(record.durationMs || 0),
          supportingEventIds: Array.isArray(record.supportingEventIds) ? record.supportingEventIds : [],
          supportingSourceIds: Array.isArray(record.supportingSourceIds) ? record.supportingSourceIds : [],
          evidenceReferences: record.evidenceReferences ?? null,
          structuredOutput: record.structuredOutput ?? null,
          warnings: Array.isArray(record.warnings) ? record.warnings : [],
          limitations: Array.isArray(record.limitations) ? record.limitations : [],
          error: record.error ?? null,
          startedAt: record.startedAt ? new Date(record.startedAt) : new Date(),
          completedAt: record.completedAt ? new Date(record.completedAt) : new Date()
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to persist agent execution record.');
    }
  },

  async finalizeAnalysisRun(runId, data = {}) {
    try {
      const prisma = getPrismaClient();
      return await prisma.intelligenceAnalysisRun.update({
        where: { id: runId },
        data: {
          status: data.status || 'completed',
          researchRunId: data.researchRunId ?? undefined,
          provider: data.provider ?? undefined,
          warnings: Array.isArray(data.warnings) ? data.warnings : [],
          limitations: Array.isArray(data.limitations) ? data.limitations : [],
          supportingEventIds: Array.isArray(data.supportingEventIds) ? data.supportingEventIds : [],
          supportingSourceIds: Array.isArray(data.supportingSourceIds) ? data.supportingSourceIds : [],
          finalReport: data.finalReport ?? null,
          error: data.error ?? null,
          completedAt: new Date()
        },
        include: {
          agentExecutions: {
            orderBy: { executionOrder: 'asc' }
          }
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to finalize intelligence analysis run.');
    }
  },

  async getAnalysisRunById(runId) {
    if (typeof runId !== 'string' || !runId.trim()) return null;
    try {
      const prisma = getPrismaClient();
      return await prisma.intelligenceAnalysisRun.findUnique({
        where: { id: runId.trim() },
        include: {
          competitor: { select: { id: true, slug: true, name: true } },
          agentExecutions: {
            orderBy: { executionOrder: 'asc' }
          }
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to retrieve intelligence analysis run.');
    }
  },

  async listAnalysisRunsByCompetitor(competitorId, limit = 15) {
    const safeLimit = Number.isFinite(Number(limit)) && Number(limit) > 0 ? Math.min(Number(limit), 50) : 15;
    try {
      const prisma = getPrismaClient();
      return await prisma.intelligenceAnalysisRun.findMany({
        where: { competitorId },
        orderBy: { startedAt: 'desc' },
        take: safeLimit,
        include: {
          agentExecutions: {
            orderBy: { executionOrder: 'asc' },
            select: {
              id: true,
              agentName: true,
              executionOrder: true,
              status: true,
              attemptCount: true,
              durationMs: true,
              warnings: true,
              error: true,
              completedAt: true
            }
          }
        }
      });
    } catch (err) {
      throw wrapDatabaseError(err, 'Failed to list intelligence analysis runs.');
    }
  }
};
