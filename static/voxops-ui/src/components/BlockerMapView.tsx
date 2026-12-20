import { useMemo } from 'react';
import { AlertTriangle, Crosshair, GitBranch, Link2, Sparkles } from 'lucide-react';
import type { JiraTicket } from '../types';

interface BlockerMapViewProps {
  tickets: JiraTicket[];
  loading: boolean;
  onFocusTicket: (issueKey: string) => void;
  onRunDemoCommand: (command: string) => void;
}

interface DirectedLinkEdge {
  id: string;
  sourceKey: string;
  targetKey: string;
  relation: string;
  isBlocks: boolean;
}

interface GraphNodeInfo {
  key: string;
  summary: string;
  status: string;
  priority: string;
  blocksCount: number;
}

function truncateText(text: string, maxLen: number): string {
  const clean = (text || '').trim();
  if (clean.length <= maxLen) {
    return clean;
  }
  return `${clean.slice(0, maxLen - 1).trim()}…`;
}

export function BlockerMapView({
  tickets,
  loading,
  onFocusTicket,
  onRunDemoCommand,
}: BlockerMapViewProps) {
  const { edges, leftNodes, rightNodes, topBottlenecks, svgHeight } = useMemo(() => {
    const ticketByKey = new Map<string, JiraTicket>();
    for (const t of tickets) {
      ticketByKey.set(t.key, t);
    }

    const edgeMap = new Map<string, DirectedLinkEdge>();
    const summaryFallback = new Map<string, string>();

    const addNormalizedEdge = (
      ticketKey: string,
      otherKey: string,
      rawType: string,
      rawRelation: string,
      direction: 'outward' | 'inward',
      otherSummary?: string
    ) => {
      if (!ticketKey || !otherKey || ticketKey === otherKey) {
        return;
      }
      if (otherSummary && !summaryFallback.has(otherKey)) {
        summaryFallback.set(otherKey, otherSummary);
      }

      const relLower = `${rawType || ''} ${rawRelation || ''}`.toLowerCase();
      const isBlocks = /block/.test(relLower);
      const isInward =
        direction === 'inward' || /\b(blocked by|duplicated by|is blocked)\b/i.test(relLower);

      // Normalize direction so left = Blocker/Source and right = Blocked/Impacted (avoids duplicate mirrored edges)
      const sourceKey = isInward ? otherKey : ticketKey;
      const targetKey = isInward ? ticketKey : otherKey;
      const normalizedRel = isBlocks
        ? 'blocks'
        : /dup/.test(relLower)
          ? 'duplicates'
          : 'relates to';

      const id = `${sourceKey}->${targetKey}::${normalizedRel}`;
      if (!edgeMap.has(id)) {
        edgeMap.set(id, {
          id,
          sourceKey,
          targetKey,
          relation: normalizedRel,
          isBlocks,
        });
      }
    };

    for (const ticket of tickets) {
      summaryFallback.set(ticket.key, ticket.summary);

      // Parse normalized DTO issueLinks (mapped from Jira fields.issuelinks outwardIssue & inwardIssue)
      for (const lnk of ticket.issueLinks || []) {
        if (!lnk?.key) {
          continue;
        }
        addNormalizedEdge(
          ticket.key,
          lnk.key,
          lnk.type || '',
          lnk.relation || '',
          lnk.direction === 'inward' ? 'inward' : 'outward',
          lnk.summary
        );
      }

      // Defensive support for any raw Jira issuelinks entries containing outwardIssue / inwardIssue directly
      const rawJiraLinks = (
        ticket as JiraTicket & {
          issuelinks?: Array<{
            type?: { name?: string; outward?: string; inward?: string };
            outwardIssue?: { key?: string; fields?: { summary?: string } };
            inwardIssue?: { key?: string; fields?: { summary?: string } };
          }>;
        }
      ).issuelinks;

      if (Array.isArray(rawJiraLinks)) {
        for (const raw of rawJiraLinks) {
          if (raw?.outwardIssue?.key) {
            addNormalizedEdge(
              ticket.key,
              raw.outwardIssue.key,
              raw.type?.name || 'Relates',
              raw.type?.outward || 'relates to',
              'outward',
              raw.outwardIssue.fields?.summary
            );
          }
          if (raw?.inwardIssue?.key) {
            addNormalizedEdge(
              ticket.key,
              raw.inwardIssue.key,
              raw.type?.name || 'Relates',
              raw.type?.inward || 'is related to',
              'inward',
              raw.inwardIssue.fields?.summary
            );
          }
        }
      }
    }

    const allEdges = [...edgeMap.values()];
    const blockCountBySource = new Map<string, number>();
    const leftSet = new Set<string>();
    const rightSet = new Set<string>();

    for (const edge of allEdges) {
      leftSet.add(edge.sourceKey);
      rightSet.add(edge.targetKey);
      blockCountBySource.set(
        edge.sourceKey,
        (blockCountBySource.get(edge.sourceKey) || 0) + (edge.isBlocks ? 1 : 0)
      );
    }

    const toNodeInfo = (key: string): GraphNodeInfo => {
      const found = ticketByKey.get(key);
      return {
        key,
        summary: found?.summary || summaryFallback.get(key) || 'Linked Jira issue',
        status: found?.status || 'Linked',
        priority: found?.priority || 'Medium',
        blocksCount: blockCountBySource.get(key) || 0,
      };
    };

    const leftList = [...leftSet]
      .map(toNodeInfo)
      .sort((a, b) => b.blocksCount - a.blocksCount || a.key.localeCompare(b.key));
    const rightList = [...rightSet].map(toNodeInfo).sort((a, b) => a.key.localeCompare(b.key));

    const bottlenecks = leftList.filter((n) => n.blocksCount > 0).slice(0, 4);
    const maxRows = Math.max(leftList.length, rightList.length, 1);
    const computedHeight = Math.max(200, maxRows * 84 + 36);

    return {
      edges: allEdges,
      leftNodes: leftList,
      rightNodes: rightList,
      topBottlenecks: bottlenecks,
      svgHeight: computedHeight,
    };
  }, [tickets]);

  const demoKey1 = tickets[0]?.key || 'CLSD-6';
  const demoKey2 = tickets[1]?.key || 'CLSD-4';
  const demoCommand = `Link ${demoKey1} as blocking ${demoKey2}`;

  const NODE_W = 248;
  const NODE_H = 62;
  const LEFT_X = 16;
  const RIGHT_X = 496;
  const ROW_STEP = 84;
  const TOP_PAD = 18;

  const leftYMap = new Map<string, number>();
  leftNodes.forEach((n, idx) => leftYMap.set(n.key, TOP_PAD + idx * ROW_STEP));
  const rightYMap = new Map<string, number>();
  rightNodes.forEach((n, idx) => rightYMap.set(n.key, TOP_PAD + idx * ROW_STEP));

  return (
    <div className="vox-card-enter flex flex-1 flex-col p-4 sm:p-5">
      {/* Header & Legend */}
      <div className="vox-divider flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div>
          <h3 className="vox-text flex items-center gap-1.5 text-xs font-bold tracking-wider uppercase">
            <GitBranch className="h-4 w-4 text-[#0C66E4]" />
            Visual Blocker &amp; Dependency Map
          </h3>
          <p className="vox-text-muted mt-0.5 text-[11px]">
            Left nodes block or impact right nodes · Click any ticket to jump into Focus War Room
          </p>
        </div>

        <div className="vox-text-muted flex items-center gap-3 text-[11px] font-semibold">
          <span className="inline-flex items-center gap-1.5">
            <span className="vox-heat-legend-dot vox-heat-critical" />
            Blocks
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="vox-heat-legend-dot vox-heat-active-1" />
            Relates / Duplicates
          </span>
        </div>
      </div>

      {/* Top Bottlenecks Strip */}
      {topBottlenecks.length > 0 && (
        <div className="vox-lozenge-danger mt-3 flex flex-wrap items-center gap-2 rounded-lg px-3.5 py-2.5 text-xs">
          <span className="inline-flex items-center gap-1.5 font-bold uppercase tracking-wider text-[10px]">
            <AlertTriangle className="h-3.5 w-3.5" />
            Top Bottlenecks:
          </span>
          {topBottlenecks.map((node) => (
            <button
              key={node.key}
              type="button"
              onClick={() => onFocusTicket(node.key)}
              className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-[11px] font-bold transition"
            >
              <span className="font-mono">{node.key}</span>
              <span className="vox-lozenge-danger rounded px-1 py-0.5 text-[9px]">
                blocks {node.blocksCount}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Graph Canvas or Interactive Empty State */}
      {loading && tickets.length === 0 ? (
        <div className="vox-subtle-box mt-4 h-56 animate-pulse rounded-xl" />
      ) : edges.length === 0 ? (
        <div className="vox-subtle-box mt-4 flex flex-col items-center justify-center rounded-xl border-dashed px-6 py-12 text-center">
          <div className="vox-btn-brand-soft flex h-12 w-12 items-center justify-center rounded-full">
            <Link2 className="h-6 w-6" />
          </div>
          <p className="vox-text mt-3 text-sm font-bold">No Issue Dependencies Linked Yet</p>
          <p className="vox-text-muted mt-1 max-w-md text-xs leading-relaxed">
            Say &ldquo;{demoCommand}&rdquo; or click the demo button below to create a real Jira
            blocking link and render the dependency map live.
          </p>
          <button
            type="button"
            onClick={() => onRunDemoCommand(demoCommand)}
            className="vox-btn-primary mt-4 inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-bold shadow-sm transition"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {demoCommand}
          </button>
        </div>
      ) : (
        <div className="vox-subtle-box mt-4 overflow-x-auto rounded-xl p-3">
          <svg
            viewBox={`0 0 760 ${svgHeight}`}
            role="img"
            aria-label="Jira issue blocker and dependency graph"
            className="h-auto w-full min-w-[600px]"
          >
            <defs>
              <marker
                id="vox-arrow-blocks"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" className="vox-svg-arrow-blocks" />
              </marker>
              <marker
                id="vox-arrow-relates"
                viewBox="0 0 10 10"
                refX="8"
                refY="5"
                markerWidth="6"
                markerHeight="6"
                orient="auto-start-reverse"
              >
                <path d="M 0 1 L 10 5 L 0 9 z" className="vox-svg-arrow-relates" />
              </marker>
            </defs>

            {/* Directed Curved Bezier Edges */}
            {edges.map((edge) => {
              const y1 = (leftYMap.get(edge.sourceKey) ?? TOP_PAD) + NODE_H / 2;
              const y2 = (rightYMap.get(edge.targetKey) ?? TOP_PAD) + NODE_H / 2;
              const x1 = LEFT_X + NODE_W;
              const x2 = RIGHT_X - 4;
              const cx1 = x1 + 92;
              const cx2 = x2 - 92;
              const midX = (x1 + x2) / 2;
              const midY = (y1 + y2) / 2 - 7;

              return (
                <g key={edge.id}>
                  <path
                    d={`M ${x1} ${y1} C ${cx1} ${y1}, ${cx2} ${y2}, ${x2} ${y2}`}
                    className={edge.isBlocks ? 'vox-svg-edge-blocks' : 'vox-svg-edge-relates'}
                    markerEnd={edge.isBlocks ? 'url(#vox-arrow-blocks)' : 'url(#vox-arrow-relates)'}
                  />
                  <text
                    x={midX}
                    y={midY}
                    textAnchor="middle"
                    fontSize="10"
                    fontWeight="700"
                    className={edge.isBlocks ? 'vox-svg-text-danger' : 'vox-svg-text-muted'}
                  >
                    {edge.relation}
                  </text>
                </g>
              );
            })}

            {/* Left Column: Blocker / Source Nodes */}
            {leftNodes.map((node) => {
              const y = leftYMap.get(node.key) ?? TOP_PAD;
              const isBottleneck = node.blocksCount > 0;
              return (
                <g
                  key={`left-${node.key}`}
                  onClick={() => onFocusTicket(node.key)}
                  className="cursor-pointer"
                >
                  <rect
                    x={LEFT_X}
                    y={y}
                    width={NODE_W}
                    height={NODE_H}
                    rx="8"
                    className={isBottleneck ? 'vox-svg-node-bottleneck' : 'vox-svg-node-box'}
                  />
                  <text
                    x={LEFT_X + 12}
                    y={y + 21}
                    fontSize="12"
                    fontWeight="700"
                    className={isBottleneck ? 'vox-svg-text-danger' : 'vox-svg-text-mono'}
                  >
                    {node.key} · {node.status}
                  </text>
                  <text
                    x={LEFT_X + 12}
                    y={y + 42}
                    fontSize="11"
                    fontWeight="600"
                    className="vox-svg-text-primary"
                  >
                    {truncateText(node.summary, 32)}
                  </text>
                </g>
              );
            })}

            {/* Right Column: Impacted / Blocked Nodes */}
            {rightNodes.map((node) => {
              const y = rightYMap.get(node.key) ?? TOP_PAD;
              return (
                <g
                  key={`right-${node.key}`}
                  onClick={() => onFocusTicket(node.key)}
                  className="cursor-pointer"
                >
                  <rect
                    x={RIGHT_X}
                    y={y}
                    width={NODE_W}
                    height={NODE_H}
                    rx="8"
                    className="vox-svg-node-target"
                  />
                  <text
                    x={RIGHT_X + 12}
                    y={y + 21}
                    fontSize="12"
                    fontWeight="700"
                    className="vox-svg-text-mono"
                  >
                    {node.key} · {node.status}
                  </text>
                  <text
                    x={RIGHT_X + 12}
                    y={y + 42}
                    fontSize="11"
                    fontWeight="600"
                    className="vox-svg-text-primary"
                  >
                    {truncateText(node.summary, 32)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}

      {/* Quick Action Footer when links exist */}
      {edges.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="vox-text-muted">
            Showing {edges.length} directed link{edges.length === 1 ? '' : 's'} across{' '}
            {new Set([...leftNodes.map((n) => n.key), ...rightNodes.map((n) => n.key)]).size}{' '}
            tickets
          </span>
          {topBottlenecks[0] && (
            <button
              type="button"
              onClick={() => onFocusTicket(topBottlenecks[0].key)}
              className="vox-btn-secondary inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition"
            >
              <Crosshair className="h-3.5 w-3.5" />
              Focus Top Blocker ({topBottlenecks[0].key})
            </button>
          )}
        </div>
      )}
    </div>
  );
}
