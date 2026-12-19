/**
 * In-memory Prisma mock helper for unit and API integration tests.
 * Mimics PostgreSQL unique constraints, relational joins, aggregations, and cascading deletes
 * without silently replacing production persistence (only injected via setPrismaClientForTest).
 */

import { randomUUID } from 'node:crypto';
import { setPrismaClientForTest } from '../../src/db/prismaClient.js';

export const DEFAULT_TEST_COMPETITORS = [
  {
    id: 'novastack',
    slug: 'novastack',
    name: 'NovaStack',
    website: 'https://novastack.io',
    industry: 'Cloud Infrastructure & Enterprise AI',
    tagline: 'Enterprise cloud orchestration platform',
    description: 'Enterprise cloud orchestration platform for automated multi-cloud deployment.',
    strategicFocus: ['Enterprise Cloud', 'FedRAMP Security', 'Multi-Region Routing'],
    techStack: ['Kubernetes', 'TypeScript', 'PostgreSQL'],
    headquarters: 'San Francisco, CA',
    employees: null,
    funding: null,
    founded: null,
    threatLevel: 'HIGH',
    threatScore: 78,
    marketShare: null,
    isDemo: true
  },
  {
    id: 'cloudforge',
    slug: 'cloudforge',
    name: 'CloudForge',
    website: 'https://cloudforge.dev',
    industry: 'CI/CD & DevSecOps Pipelines',
    tagline: 'DevSecOps pipeline automation',
    description: 'Automated CI/CD and container security pipeline vendor.',
    strategicFocus: ['DevSecOps', 'Container Security'],
    techStack: ['Go', 'Rust', 'Docker'],
    headquarters: 'Austin, TX',
    employees: null,
    funding: null,
    founded: null,
    threatLevel: 'MEDIUM',
    threatScore: 62,
    marketShare: null,
    isDemo: true
  },
  {
    id: 'datapilot',
    slug: 'datapilot',
    name: 'DataPilot',
    website: 'https://datapilot.ai',
    industry: 'Predictive Analytics & BI Co-pilots',
    tagline: 'Predictive BI analytics',
    description: 'Enterprise analytics and predictive intelligence software.',
    strategicFocus: ['Predictive BI', 'Workflow Automation'],
    techStack: ['Python', 'SQL', 'React'],
    headquarters: 'New York, NY',
    employees: null,
    funding: null,
    founded: null,
    threatLevel: 'MEDIUM',
    threatScore: 58,
    marketShare: null,
    isDemo: true
  }
];

function clone(val) {
  return val === undefined ? undefined : structuredClone(val);
}

function matchStringFilter(actual, cond) {
  if (cond === undefined) return true;
  if (cond === null) return actual === null || actual === undefined;
  if (cond instanceof Date) {
    return actual instanceof Date && actual.getTime() === cond.getTime();
  }
  if (typeof cond === 'string') return actual === cond;
  if (typeof cond === 'object') {
    if (cond.not !== undefined) {
      if (cond.not === null) return actual !== null && actual !== undefined;
      return actual !== cond.not;
    }
    if (Array.isArray(cond.in)) {
      return cond.in.includes(actual);
    }
    const actualStr = actual == null ? '' : String(actual);
    const ci = cond.mode === 'insensitive';
    if (cond.equals !== undefined) {
      return ci
        ? actualStr.toLowerCase() === String(cond.equals).toLowerCase()
        : actualStr === cond.equals;
    }
    if (cond.contains !== undefined) {
      return ci
        ? actualStr.toLowerCase().includes(String(cond.contains).toLowerCase())
        : actualStr.includes(String(cond.contains));
    }
  }
  return false;
}

function makeP2002(target = ['unique']) {
  const err = new Error('Unique constraint failed');
  err.code = 'P2002';
  err.meta = { target };
  return err;
}

export function createMockPrismaClient({ seedDefaults = true } = {}) {
  const store = {
    competitors: new Map(),
    researchRuns: new Map(),
    researchSources: new Map(),
    competitiveEvents: new Map(),
    analysisRuns: new Map(),
    agentExecutions: new Map(),
    movements: new Map(),
    threats: new Map(),
    opportunities: new Map(),
    signals: new Map(),
    recommendations: new Map(),
    gapAnalyses: new Map(),
    alerts: new Map()
  };

  function seed(items = DEFAULT_TEST_COMPETITORS) {
    const now = new Date();
    for (const c of items) {
      store.competitors.set(c.id, {
        ...clone(c),
        createdAt: c.createdAt ? new Date(c.createdAt) : new Date(now),
        updatedAt: c.updatedAt ? new Date(c.updatedAt) : new Date(now)
      });
    }
  }

  function reset({ reseed = seedDefaults } = {}) {
    store.competitors.clear();
    store.researchRuns.clear();
    store.researchSources.clear();
    store.competitiveEvents.clear();
    store.analysisRuns.clear();
    store.agentExecutions.clear();
    store.movements.clear();
    store.threats.clear();
    store.opportunities.clear();
    store.signals.clear();
    store.recommendations.clear();
    store.gapAnalyses.clear();
    store.alerts.clear();
    if (reseed) seed();
  }

  if (seedDefaults) seed();

  function matchesCompetitorWhere(comp, where = {}) {
    if (!where) return true;
    if (where.OR) {
      return where.OR.some((sub) => matchesCompetitorWhere(comp, sub));
    }
    if (where.id !== undefined && !matchStringFilter(comp.id, where.id)) return false;
    if (where.slug !== undefined && !matchStringFilter(comp.slug, where.slug)) return false;
    if (where.name !== undefined && !matchStringFilter(comp.name, where.name)) return false;
    return true;
  }

  function matchesEventWhere(evt, where = {}) {
    if (!where) return true;
    if (where.OR) {
      if (!where.OR.some((sub) => matchesEventWhere(evt, sub))) return false;
    }
    if (where.id !== undefined && !matchStringFilter(evt.id, where.id)) return false;
    if (where.competitorId !== undefined && !matchStringFilter(evt.competitorId, where.competitorId)) return false;
    if (where.sourceId !== undefined && !matchStringFilter(evt.sourceId, where.sourceId)) return false;
    if (where.category !== undefined && !matchStringFilter(evt.category, where.category)) return false;
    if (where.title !== undefined && !matchStringFilter(evt.title, where.title)) return false;
    if (where.normalizedTitle !== undefined && !matchStringFilter(evt.normalizedTitle, where.normalizedTitle)) return false;
    if (where.evidenceQuality !== undefined && !matchStringFilter(evt.evidenceQuality, where.evidenceQuality)) return false;
    if (where.description !== undefined && !matchStringFilter(evt.description, where.description)) return false;
    if (where.strategicImplications !== undefined && !matchStringFilter(evt.strategicImplications, where.strategicImplications)) return false;
    if (where.eventDate !== undefined && !matchStringFilter(evt.eventDate, where.eventDate)) return false;
    if (where.publicationDate !== undefined && !matchStringFilter(evt.publicationDate, where.publicationDate)) return false;
    if (where.hindsightSyncedAt !== undefined && !matchStringFilter(evt.hindsightSyncedAt, where.hindsightSyncedAt)) return false;
    if (where.hindsightSyncStatus !== undefined && !matchStringFilter(evt.hindsightSyncStatus, where.hindsightSyncStatus)) return false;
    if (where.tags?.has !== undefined) {
      const needle = String(where.tags.has).toLowerCase();
      if (!Array.isArray(evt.tags) || !evt.tags.some((t) => String(t).toLowerCase() === needle)) {
        return false;
      }
    }
    if (where.competitor) {
      const comp = store.competitors.get(evt.competitorId);
      if (!comp || !matchesCompetitorWhere(comp, where.competitor)) return false;
    }
    return true;
  }

  function applyOrder(rows, orderBy) {
    if (!orderBy) return rows;
    const specs = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((a, b) => {
      for (const spec of specs) {
        const [field, dir] = Object.entries(spec)[0];
        const va = a[field] instanceof Date ? a[field].getTime() : (a[field] ? new Date(a[field]).getTime() || a[field] : 0);
        const vb = b[field] instanceof Date ? b[field].getTime() : (b[field] ? new Date(b[field]).getTime() || b[field] : 0);
        if (va < vb) return dir === 'desc' ? 1 : -1;
        if (va > vb) return dir === 'desc' ? -1 : 1;
      }
      return 0;
    });
  }

  function hydrateCompetitor(comp, args = {}) {
    if (!comp) return null;
    const out = clone(comp);
    const compEvents = Array.from(store.competitiveEvents.values()).filter((e) => e.competitorId === comp.id);
    const compSources = Array.from(store.researchSources.values()).filter((s) => s.competitorId === comp.id);
    const compRuns = Array.from(store.researchRuns.values()).filter((r) => r.competitorId === comp.id);

    if (args.include?._count) {
      out._count = {
        events: compEvents.length,
        sources: compSources.length,
        researchRuns: compRuns.length
      };
    }
    if (args.include?.events) {
      let evts = applyOrder(compEvents, args.include.events.orderBy);
      if (args.include.events.take) evts = evts.slice(0, args.include.events.take);
      out.events = evts.map((e) => ({
        ...clone(e),
        ...(args.include.events.include?.source ? { source: clone(store.researchSources.get(e.sourceId) || null) } : {})
      }));
    }
    if (args.include?.sources) {
      let srcs = applyOrder(compSources, args.include.sources.orderBy);
      if (args.include.sources.take) srcs = srcs.slice(0, args.include.sources.take);
      out.sources = srcs.map(clone);
    }
    if (args.include?.researchRuns) {
      let runs = applyOrder(compRuns, args.include.researchRuns.orderBy);
      if (args.include.researchRuns.take) runs = runs.slice(0, args.include.researchRuns.take);
      out.researchRuns = runs.map(clone);
    }
    if (args.select) {
      const selected = {};
      for (const k of Object.keys(args.select)) {
        if (args.select[k]) selected[k] = out[k];
      }
      return selected;
    }
    return out;
  }

  function hydrateEvent(evt, args = {}) {
    if (!evt) return null;
    const out = clone(evt);
    if (args.include?.competitor) {
      const comp = store.competitors.get(evt.competitorId) || null;
      if (comp && args.include.competitor.select) {
        out.competitor = {};
        for (const k of Object.keys(args.include.competitor.select)) {
          if (args.include.competitor.select[k]) out.competitor[k] = comp[k];
        }
      } else {
        out.competitor = clone(comp);
      }
    }
    if (args.include?.source) {
      out.source = clone(evt.sourceId ? store.researchSources.get(evt.sourceId) || null : null);
    }
    return out;
  }

  const client = {
    _isMockPrisma: true,
    _store: store,
    reset,
    seed,
    async $queryRaw() {
      return [{ '?column?': 1 }];
    },
    async $disconnect() {},
    async $transaction(fnOrOps, options = {}) {
      // Snapshot before running transaction so thrown errors roll back atomically
      const snapshot = {
        competitors: clone(Array.from(store.competitors.entries())),
        researchRuns: clone(Array.from(store.researchRuns.entries())),
        researchSources: clone(Array.from(store.researchSources.entries())),
        competitiveEvents: clone(Array.from(store.competitiveEvents.entries())),
        analysisRuns: clone(Array.from(store.analysisRuns.entries())),
        agentExecutions: clone(Array.from(store.agentExecutions.entries())),
        movements: clone(Array.from(store.movements.entries())),
        threats: clone(Array.from(store.threats.entries())),
        opportunities: clone(Array.from(store.opportunities.entries())),
        signals: clone(Array.from(store.signals.entries())),
        recommendations: clone(Array.from(store.recommendations.entries())),
        gapAnalyses: clone(Array.from(store.gapAnalyses.entries())),
        alerts: clone(Array.from(store.alerts.entries()))
      };
      const restoreSnapshot = () => {
        store.competitors = new Map(snapshot.competitors);
        store.researchRuns = new Map(snapshot.researchRuns);
        store.researchSources = new Map(snapshot.researchSources);
        store.competitiveEvents = new Map(snapshot.competitiveEvents);
        store.analysisRuns = new Map(snapshot.analysisRuns);
        store.agentExecutions = new Map(snapshot.agentExecutions);
        store.movements = new Map(snapshot.movements);
        store.threats = new Map(snapshot.threats);
        store.opportunities = new Map(snapshot.opportunities);
        store.signals = new Map(snapshot.signals);
        store.recommendations = new Map(snapshot.recommendations);
        store.gapAnalyses = new Map(snapshot.gapAnalyses);
        store.alerts = new Map(snapshot.alerts);
      };

      if (Array.isArray(fnOrOps)) {
        try {
          return await Promise.all(fnOrOps);
        } catch (err) {
          restoreSnapshot();
          throw err;
        }
      }

      const timeoutMs = Number.isFinite(Number(options?.timeout)) && Number(options.timeout) > 0
        ? Number(options.timeout)
        : 5000;
      const txState = { active: true, expired: false };
      const timer = setTimeout(() => {
        txState.active = false;
        txState.expired = true;
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      const makeClosedTxErr = (modelName = 'researchSource', opName = 'findUnique') => {
        const err = new Error(
          `Invalid \`prisma.${modelName}.${opName}()\` invocation:\n\nTransaction API error: Transaction not found. Transaction ID is invalid, refers to an old closed transaction Prisma doesn't have information about anymore.`
        );
        err.code = 'P2028';
        return err;
      };

      const txClient = new Proxy(client, {
        get(target, prop) {
          if (
            prop === '$transaction' ||
            prop === '$connect' ||
            prop === '$disconnect' ||
            prop === '$queryRaw' ||
            prop === '_isMockPrisma' ||
            prop === '_store' ||
            prop === 'reset' ||
            prop === 'seed'
          ) {
            return undefined;
          }
          const val = Reflect.get(target, prop);
          if (val && typeof val === 'object') {
            return new Proxy(val, {
              get(dTarget, dProp) {
                const fn = Reflect.get(dTarget, dProp);
                if (typeof fn !== 'function') return fn;
                return (...args) => {
                  if (!txState.active) {
                    return Promise.reject(makeClosedTxErr(String(prop), String(dProp)));
                  }
                  return fn.apply(dTarget, args);
                };
              }
            });
          }
          return val;
        }
      });

      try {
        const res = await fnOrOps(txClient);
        if (txState.expired) {
          restoreSnapshot();
          throw makeClosedTxErr('transaction', 'commit');
        }
        return res;
      } catch (err) {
        restoreSnapshot();
        throw err;
      } finally {
        clearTimeout(timer);
        txState.active = false;
      }
    },

    competitor: {
      async findMany(args = {}) {
        let rows = Array.from(store.competitors.values()).filter((c) => matchesCompetitorWhere(c, args.where));
        rows = applyOrder(rows, args.orderBy);
        if (args.take) rows = rows.slice(0, args.take);
        return rows.map((c) => hydrateCompetitor(c, args));
      },
      async findFirst(args = {}) {
        const found = Array.from(store.competitors.values()).find((c) => matchesCompetitorWhere(c, args.where));
        return hydrateCompetitor(found, args);
      },
      async findUnique(args = {}) {
        const found = Array.from(store.competitors.values()).find((c) => matchesCompetitorWhere(c, args.where));
        return hydrateCompetitor(found, args);
      },
      async count(args = {}) {
        return Array.from(store.competitors.values()).filter((c) => matchesCompetitorWhere(c, args.where)).length;
      },
      async aggregate() {
        const all = Array.from(store.competitors.values());
        const avgScore = all.length > 0 ? all.reduce((s, c) => s + (c.threatScore ?? 50), 0) / all.length : null;
        return { _avg: { threatScore: avgScore } };
      },
      async create({ data, ...rest }) {
        for (const existing of store.competitors.values()) {
          if (existing.slug === data.slug) throw makeP2002(['slug']);
          if (existing.id === data.id) throw makeP2002(['id']);
        }
        const now = new Date();
        const record = {
          id: data.id || randomUUID(),
          slug: data.slug,
          name: data.name,
          website: data.website ?? null,
          industry: data.industry || 'General',
          description: data.description || '',
          tagline: data.tagline ?? null,
          strategicFocus: data.strategicFocus || [],
          techStack: data.techStack || [],
          headquarters: data.headquarters ?? null,
          employees: data.employees ?? null,
          funding: data.funding ?? null,
          founded: data.founded ?? null,
          threatLevel: data.threatLevel || 'MEDIUM',
          threatScore: data.threatScore ?? 50,
          marketShare: data.marketShare ?? null,
          isDemo: Boolean(data.isDemo),
          createdAt: now,
          updatedAt: now
        };
        store.competitors.set(record.id, record);
        return hydrateCompetitor(record, rest);
      },
      async update({ where, data, ...rest }) {
        const existing = store.competitors.get(where.id);
        if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const updated = { ...existing, ...clone(data), updatedAt: new Date() };
        store.competitors.set(existing.id, updated);
        return hydrateCompetitor(updated, rest);
      },
      async delete({ where }) {
        const existing = store.competitors.get(where.id);
        if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        store.competitors.delete(existing.id);
        // Cascade deletes
        for (const [k, v] of store.researchRuns.entries()) {
          if (v.competitorId === existing.id) store.researchRuns.delete(k);
        }
        for (const [k, v] of store.researchSources.entries()) {
          if (v.competitorId === existing.id) store.researchSources.delete(k);
        }
        for (const [k, v] of store.competitiveEvents.entries()) {
          if (v.competitorId === existing.id) store.competitiveEvents.delete(k);
        }
        for (const [k, v] of store.analysisRuns.entries()) {
          if (v.competitorId === existing.id) {
            for (const [ak, av] of store.agentExecutions.entries()) {
              if (av.analysisRunId === k) store.agentExecutions.delete(ak);
            }
            store.analysisRuns.delete(k);
          }
        }
        for (const mapRef of [store.movements, store.threats, store.opportunities, store.signals, store.recommendations, store.alerts]) {
          for (const [k, v] of mapRef.entries()) {
            if (v.competitorId === existing.id) mapRef.delete(k);
          }
        }
        for (const [k, v] of store.gapAnalyses.entries()) {
          if (v.subjectCompetitorId === existing.id) store.gapAnalyses.delete(k);
        }
        return clone(existing);
      }
    },

    researchRun: {
      async create({ data }) {
        if (!store.competitors.has(data.competitorId)) {
          throw Object.assign(new Error('Foreign key failed'), { code: 'P2003' });
        }
        const record = {
          id: data.id || randomUUID(),
          competitorId: data.competitorId,
          status: data.status,
          provider: data.provider ?? null,
          topic: data.topic ?? null,
          queriesExecuted: data.queriesExecuted || [],
          startedAt: new Date(),
          completedAt: null,
          sourcesDiscovered: 0,
          unsafeSourcesRejected: 0,
          sourcesBlockedByRobots: 0,
          pagesAttempted: 0,
          pagesFetched: 0,
          pagesInaccessible: 0,
          eventsExtracted: 0,
          eventsRejected: 0,
          duplicatesSkipped: 0,
          newEventsIndexed: 0,
          diagnosticMetadata: null
        };
        store.researchRuns.set(record.id, record);
        return clone(record);
      },
      async update({ where, data }) {
        const existing = store.researchRuns.get(where.id);
        if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const updated = { ...existing };
        for (const [k, v] of Object.entries(data)) {
          if (v !== undefined) updated[k] = clone(v);
        }
        store.researchRuns.set(existing.id, updated);
        return clone(updated);
      },
      async findMany(args = {}) {
        let rows = Array.from(store.researchRuns.values()).filter((r) => {
          if (args.where?.competitorId && r.competitorId !== args.where.competitorId) return false;
          return true;
        });
        rows = applyOrder(rows, args.orderBy);
        if (args.take) rows = rows.slice(0, args.take);
        return rows.map(clone);
      }
    },

    researchSource: {
      async findUnique({ where }) {
        if (where.id) return clone(store.researchSources.get(where.id) || null);
        if (where.competitorId_normalizedUrl) {
          const { competitorId, normalizedUrl } = where.competitorId_normalizedUrl;
          const found = Array.from(store.researchSources.values()).find(
            (s) => s.competitorId === competitorId && s.normalizedUrl === normalizedUrl
          );
          return clone(found || null);
        }
        return null;
      },
      async create({ data }) {
        if (!store.competitors.has(data.competitorId)) {
          throw Object.assign(new Error('Foreign key failed'), { code: 'P2003' });
        }
        for (const existing of store.researchSources.values()) {
          if (existing.competitorId === data.competitorId && existing.normalizedUrl === data.normalizedUrl) {
            throw makeP2002(['competitorId', 'normalizedUrl']);
          }
        }
        const record = {
          id: data.id || randomUUID(),
          competitorId: data.competitorId,
          researchRunId: data.researchRunId ?? null,
          url: data.url,
          normalizedUrl: data.normalizedUrl,
          title: data.title ?? null,
          publisherDomain: data.publisherDomain ?? null,
          publicationDate: data.publicationDate ?? null,
          accessStatus: data.accessStatus,
          evidenceQuality: data.evidenceQuality,
          robotsPolicyStatus: data.robotsPolicyStatus ?? null,
          retrievedAt: new Date(),
          provenanceMetadata: data.provenanceMetadata ?? null
        };
        store.researchSources.set(record.id, record);
        return clone(record);
      },
      async createMany({ data = [], skipDuplicates = false }) {
        let count = 0;
        for (const item of data) {
          if (!store.competitors.has(item.competitorId)) {
            throw Object.assign(new Error('Foreign key failed'), { code: 'P2003' });
          }
          const dup = Array.from(store.researchSources.values()).find(
            (existing) => existing.competitorId === item.competitorId && existing.normalizedUrl === item.normalizedUrl
          );
          if (dup) {
            if (skipDuplicates) continue;
            throw makeP2002(['competitorId', 'normalizedUrl']);
          }
          const record = {
            id: item.id || randomUUID(),
            competitorId: item.competitorId,
            researchRunId: item.researchRunId ?? null,
            url: item.url,
            normalizedUrl: item.normalizedUrl,
            title: item.title ?? null,
            publisherDomain: item.publisherDomain ?? null,
            publicationDate: item.publicationDate ?? null,
            accessStatus: item.accessStatus,
            evidenceQuality: item.evidenceQuality,
            robotsPolicyStatus: item.robotsPolicyStatus ?? null,
            retrievedAt: new Date(),
            provenanceMetadata: item.provenanceMetadata ?? null
          };
          store.researchSources.set(record.id, record);
          count += 1;
        }
        return { count };
      },
      async upsert({ where, create, update }) {
        const pair = where?.competitorId_normalizedUrl;
        const existing = pair
          ? Array.from(store.researchSources.values()).find(
              (s) => s.competitorId === pair.competitorId && s.normalizedUrl === pair.normalizedUrl
            )
          : (where?.id ? store.researchSources.get(where.id) : null);
        if (existing) {
          const updated = { ...existing, ...clone(update) };
          store.researchSources.set(existing.id, updated);
          return clone(updated);
        }
        return this.create({ data: create });
      },
      async update({ where, data }) {
        const existing = store.researchSources.get(where.id);
        if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const updated = { ...existing, ...clone(data) };
        store.researchSources.set(existing.id, updated);
        return clone(updated);
      },
      async findMany(args = {}) {
        let rows = Array.from(store.researchSources.values()).filter((s) => {
          if (args.where?.competitorId && !matchStringFilter(s.competitorId, args.where.competitorId)) return false;
          if (args.where?.normalizedUrl && !matchStringFilter(s.normalizedUrl, args.where.normalizedUrl)) return false;
          return true;
        });
        rows = applyOrder(rows, args.orderBy);
        return rows.map(clone);
      },
      async count(args = {}) {
        return Array.from(store.researchSources.values()).filter((s) => {
          if (args.where?.competitorId && s.competitorId !== args.where.competitorId) return false;
          return true;
        }).length;
      }
    },

    competitiveEvent: {
      async findUnique({ where, ...rest }) {
        let found = null;
        if (where.id) {
          found = store.competitiveEvents.get(where.id) || null;
        } else if (where.competitorId_sourceId_normalizedTitle) {
          const { competitorId, sourceId, normalizedTitle } = where.competitorId_sourceId_normalizedTitle;
          if (sourceId !== null && sourceId !== undefined) {
            found = Array.from(store.competitiveEvents.values()).find(
              (e) => e.competitorId === competitorId && e.sourceId === sourceId && e.normalizedTitle === normalizedTitle
            ) || null;
          }
        }
        return hydrateEvent(found, rest);
      },
      async findFirst({ where, ...rest }) {
        const rows = Array.from(store.competitiveEvents.values()).filter((e) => matchesEventWhere(e, where));
        const ordered = rest.orderBy ? applyOrder(rows, rest.orderBy) : rows;
        return hydrateEvent(ordered[0] || null, rest);
      },
      async findMany(args = {}) {
        let rows = Array.from(store.competitiveEvents.values()).filter((e) => matchesEventWhere(e, args.where));
        rows = applyOrder(rows, args.orderBy);
        if (args.take) rows = rows.slice(0, args.take);
        return rows.map((e) => {
          if (args.select) {
            const sel = {};
            for (const k of Object.keys(args.select)) {
              if (args.select[k]) sel[k] = clone(e[k]);
            }
            return sel;
          }
          return hydrateEvent(e, args);
        });
      },
      async count(args = {}) {
        return Array.from(store.competitiveEvents.values()).filter((e) => matchesEventWhere(e, args.where)).length;
      },
      async create({ data, ...rest }) {
        if (data.sourceId) {
          for (const existing of store.competitiveEvents.values()) {
            if (
              existing.competitorId === data.competitorId &&
              existing.sourceId === data.sourceId &&
              existing.normalizedTitle === data.normalizedTitle
            ) {
              throw makeP2002(['competitorId', 'sourceId', 'normalizedTitle']);
            }
          }
        }
        const now = new Date();
        const record = {
          id: data.id || randomUUID(),
          competitorId: data.competitorId,
          sourceId: data.sourceId ?? null,
          researchRunId: data.researchRunId ?? null,
          title: data.title,
          normalizedTitle: data.normalizedTitle,
          description: data.description || '',
          category: data.category || 'General',
          eventDate: data.eventDate ?? null,
          publicationDate: data.publicationDate ?? null,
          detectedAt: now,
          severity: data.severity || 'MEDIUM',
          impactScore: data.impactScore ?? null,
          evidenceQuality: data.evidenceQuality ?? null,
          extractionStatus: data.extractionStatus ?? null,
          confidence: data.confidence ?? null,
          evidenceExcerpt: data.evidenceExcerpt ?? null,
          strategicImplications: data.strategicImplications ?? null,
          tags: data.tags || [],
          hindsightMemoryId: null,
          hindsightSyncedAt: null,
          hindsightSyncStatus: data.hindsightSyncStatus || 'pending',
          hindsightSyncError: data.hindsightSyncError ?? null,
          hindsightSyncAttempts: data.hindsightSyncAttempts ?? 0,
          hindsightLastAttemptAt: data.hindsightLastAttemptAt ?? null,
          createdAt: now,
          updatedAt: now
        };
        store.competitiveEvents.set(record.id, record);
        return hydrateEvent(record, rest);
      },
      async update({ where, data, ...rest }) {
        const existing = store.competitiveEvents.get(where.id);
        if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const nextData = clone(data);
        if (nextData.hindsightSyncAttempts && typeof nextData.hindsightSyncAttempts === 'object' && nextData.hindsightSyncAttempts.increment) {
          nextData.hindsightSyncAttempts = (existing.hindsightSyncAttempts || 0) + nextData.hindsightSyncAttempts.increment;
        }
        const updated = { ...existing, ...nextData, updatedAt: new Date() };
        store.competitiveEvents.set(existing.id, updated);
        return hydrateEvent(updated, rest);
      }
    },

    intelligenceAnalysisRun: {
      async create({ data }) {
        if (!store.competitors.has(data.competitorId)) {
          throw Object.assign(new Error('Foreign key failed'), { code: 'P2003' });
        }
        const now = new Date();
        const record = {
          id: data.id || randomUUID(),
          competitorId: data.competitorId,
          researchRunId: data.researchRunId ?? null,
          objective: data.objective,
          scope: data.scope || 'full',
          forceFreshResearch: Boolean(data.forceFreshResearch),
          status: data.status || 'running',
          provider: data.provider ?? null,
          warnings: data.warnings || [],
          limitations: data.limitations || [],
          supportingEventIds: data.supportingEventIds || [],
          supportingSourceIds: data.supportingSourceIds || [],
          finalReport: data.finalReport ?? null,
          error: data.error ?? null,
          startedAt: now,
          completedAt: null,
          createdAt: now,
          updatedAt: now
        };
        store.analysisRuns.set(record.id, record);
        return clone(record);
      },
      async update({ where, data, include }) {
        const existing = store.analysisRuns.get(where.id);
        if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
        const next = { ...existing };
        for (const [k, v] of Object.entries(data)) {
          if (v !== undefined) next[k] = clone(v);
        }
        next.updatedAt = new Date();
        store.analysisRuns.set(existing.id, next);
        const out = clone(next);
        if (include?.agentExecutions) {
          let execs = Array.from(store.agentExecutions.values()).filter((e) => e.analysisRunId === existing.id);
          execs = applyOrder(execs, include.agentExecutions.orderBy);
          out.agentExecutions = execs.map(clone);
        }
        return out;
      },
      async findUnique({ where, include }) {
        const existing = store.analysisRuns.get(where.id);
        if (!existing) return null;
        const out = clone(existing);
        if (include?.competitor) {
          const comp = store.competitors.get(existing.competitorId) || null;
          out.competitor = comp ? { id: comp.id, slug: comp.slug, name: comp.name } : null;
        }
        if (include?.agentExecutions) {
          let execs = Array.from(store.agentExecutions.values()).filter((e) => e.analysisRunId === existing.id);
          execs = applyOrder(execs, include.agentExecutions.orderBy);
          out.agentExecutions = execs.map(clone);
        }
        return out;
      },
      async findMany(args = {}) {
        let rows = Array.from(store.analysisRuns.values()).filter((r) => {
          if (args.where?.competitorId && r.competitorId !== args.where.competitorId) return false;
          return true;
        });
        rows = applyOrder(rows, args.orderBy);
        if (args.take) rows = rows.slice(0, args.take);
        return rows.map((r) => {
          const out = clone(r);
          if (args.include?.agentExecutions) {
            let execs = Array.from(store.agentExecutions.values()).filter((e) => e.analysisRunId === r.id);
            execs = applyOrder(execs, args.include.agentExecutions.orderBy);
            out.agentExecutions = execs.map(clone);
          }
          return out;
        });
      }
    },

    agentExecutionRecord: {
      async create({ data }) {
        if (!store.analysisRuns.has(data.analysisRunId)) {
          throw Object.assign(new Error('Foreign key failed'), { code: 'P2003' });
        }
        const record = {
          id: data.id || randomUUID(),
          analysisRunId: data.analysisRunId,
          competitorId: data.competitorId,
          agentName: data.agentName,
          executionOrder: data.executionOrder ?? 0,
          status: data.status,
          attemptCount: data.attemptCount ?? 1,
          durationMs: data.durationMs ?? 0,
          supportingEventIds: data.supportingEventIds || [],
          supportingSourceIds: data.supportingSourceIds || [],
          evidenceReferences: data.evidenceReferences ?? null,
          structuredOutput: data.structuredOutput ?? null,
          warnings: data.warnings || [],
          limitations: data.limitations || [],
          error: data.error ?? null,
          startedAt: data.startedAt ? new Date(data.startedAt) : new Date(),
          completedAt: data.completedAt ? new Date(data.completedAt) : new Date()
        };
        store.agentExecutions.set(record.id, record);
        return clone(record);
      }
    },

    ...(() => {
      const makeDelegate = (mapRef, matchUnique, hydrateExtra = null) => ({
        async findUnique({ where }) {
          if (where.id) return clone(mapRef.get(where.id) || null);
          const found = Array.from(mapRef.values()).find((r) => matchUnique(r, where));
          return clone(found || null);
        },
        async findMany(args = {}) {
          let rows = Array.from(mapRef.values()).filter((r) => {
            if (args.where?.competitorId && !matchStringFilter(r.competitorId, args.where.competitorId)) return false;
            if (args.where?.subjectCompetitorId && !matchStringFilter(r.subjectCompetitorId, args.where.subjectCompetitorId)) return false;
            if (args.where?.status && !matchStringFilter(r.status, args.where.status)) return false;
            if (args.where?.normalizedKey && !matchStringFilter(r.normalizedKey, args.where.normalizedKey)) return false;
            if (args.where?.normalizedTitle && !matchStringFilter(r.normalizedTitle, args.where.normalizedTitle)) return false;
            return true;
          });
          rows = applyOrder(rows, args.orderBy);
          if (args.take) rows = rows.slice(0, args.take);
          return rows.map((r) => {
            const out = clone(r);
            if (hydrateExtra) hydrateExtra(out, args);
            return out;
          });
        },
        async create({ data }) {
          const dup = Array.from(mapRef.values()).find((r) => matchUnique(r, data));
          if (dup) throw makeP2002(['unique']);
          const now = new Date();
          const rec = { id: data.id || randomUUID(), ...clone(data), firstDetectedAt: data.firstDetectedAt || now, createdAt: now, updatedAt: now };
          mapRef.set(rec.id, rec);
          return clone(rec);
        },
        async createMany({ data = [], skipDuplicates = false }) {
          let count = 0;
          const now = new Date();
          for (const item of data) {
            const dup = Array.from(mapRef.values()).find((r) => matchUnique(r, item));
            if (dup) {
              if (skipDuplicates) continue;
              throw makeP2002(['unique']);
            }
            const rec = { id: item.id || randomUUID(), ...clone(item), firstDetectedAt: item.firstDetectedAt || now, createdAt: now, updatedAt: now };
            mapRef.set(rec.id, rec);
            count += 1;
          }
          return { count };
        },
        async update({ where, data }) {
          const existing = mapRef.get(where.id);
          if (!existing) throw Object.assign(new Error('Not found'), { code: 'P2025' });
          if (where.updatedAt !== undefined) {
            const expectedTs = where.updatedAt instanceof Date ? where.updatedAt.getTime() : new Date(where.updatedAt).getTime();
            const actualTs = existing.updatedAt instanceof Date ? existing.updatedAt.getTime() : new Date(existing.updatedAt).getTime();
            if (expectedTs !== actualTs) {
              throw Object.assign(new Error('Record modified concurrently'), { code: 'P2025' });
            }
          }
          const next = { ...existing, ...clone(data), updatedAt: new Date() };
          mapRef.set(existing.id, next);
          return clone(next);
        },
        async upsert({ where, create, update }) {
          const existing = Array.from(mapRef.values()).find((r) => matchUnique(r, where));
          if (existing) {
            const next = { ...existing, ...clone(update), updatedAt: new Date() };
            mapRef.set(existing.id, next);
            return clone(next);
          }
          const now = new Date();
          const rec = { id: create.id || randomUUID(), ...clone(create), firstDetectedAt: create.firstDetectedAt || now, createdAt: now, updatedAt: now };
          mapRef.set(rec.id, rec);
          return clone(rec);
        }
      });

      const matchByCompNormTitle = (r, keyObj) => {
        const pair = keyObj.competitorId_normalizedTitle || keyObj;
        return r.competitorId === pair.competitorId && r.normalizedTitle === pair.normalizedTitle;
      };

      return {
        competitorMovement: makeDelegate(store.movements, (r, keyObj) => {
          const t = keyObj.competitorId_category_normalizedKey || keyObj;
          return r.competitorId === t.competitorId && r.category === t.category && r.normalizedKey === t.normalizedKey;
        }),
        threatAssessment: makeDelegate(store.threats, matchByCompNormTitle),
        opportunityAssessment: makeDelegate(store.opportunities, matchByCompNormTitle),
        predictiveSignal: makeDelegate(store.signals, matchByCompNormTitle),
        strategicRecommendationRecord: makeDelegate(store.recommendations, matchByCompNormTitle),
        strategicGapAnalysis: makeDelegate(store.gapAnalyses, () => false),
        intelligenceAlert: makeDelegate(
          store.alerts,
          (r, keyObj) => {
            const p = keyObj.competitorId_dedupeKey || keyObj;
            return r.competitorId === p.competitorId && r.dedupeKey === p.dedupeKey;
          },
          (out, args) => {
            if (args.include?.competitor) {
              const comp = store.competitors.get(out.competitorId);
              out.competitor = comp ? { id: comp.id, slug: comp.slug, name: comp.name } : null;
            }
          }
        )
      };
    })()
  };

  return client;
}

export function installMockPrisma(options = {}) {
  const client = createMockPrismaClient(options);
  setPrismaClientForTest(client);
  return client;
}

export function uninstallMockPrisma() {
  setPrismaClientForTest(null);
}
