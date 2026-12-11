"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  useDroppable,
  useDraggable,
  closestCorners,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import type { Deal, PipelineStage } from "@/types";
import { DealCard } from "./deal-card";
import { Button } from "@/components/ui/button";
import { ArrowRight, MessageSquare, Pencil, Plus } from "lucide-react";
import { ItemContextMenu } from "@/components/ui/context-menu";
import { useAuth } from "@/hooks/use-auth";
import { formatCurrency } from "@/lib/currency";
import { useTranslations } from "next-intl";
import { useNow } from "@/hooks/use-now";
import type { FunilExtras } from "@/hooks/use-funil-extras";
import { openTotal, stageAge } from "@/lib/funil/cartao";

interface PipelineBoardProps {
  stages: PipelineStage[];
  deals: Deal[];
  onDealMoved: (dealId: string, newStageId: string) => void;
  onAddDeal: (stageId: string) => void;
  onEditDeal: (deal: Deal) => void;
  /** Conversation, next task and tags per deal (C5). */
  extras?: FunilExtras;
}

export function PipelineBoard({
  stages,
  deals,
  onDealMoved,
  onAddDeal,
  onEditDeal,
  extras,
}: PipelineBoardProps) {
  const { defaultCurrency } = useAuth();
  // "há N dias" ticks over without a reload.
  const nowMs = useNow(10 * 60_000);
  const [activeDealId, setActiveDealId] = useState<string | null>(null);

  const sortedStages = useMemo(
    () => [...stages].sort((a, b) => a.position - b.position),
    [stages],
  );

  const dealsByStage = useMemo(() => {
    const map = new Map<string, Deal[]>();
    for (const stage of sortedStages) map.set(stage.id, []);
    for (const deal of deals) {
      const bucket = map.get(deal.stage_id);
      if (bucket) bucket.push(deal);
    }
    return map;
  }, [sortedStages, deals]);

  const sensors = useSensors(
    // 5px activation distance avoids clicks being interpreted as drags.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    // Keyboard drag support: focus a card, Space to pick up, arrows to move,
    // Space to drop, Escape to cancel.
    useSensor(KeyboardSensor),
  );

  const activeDeal = activeDealId
    ? deals.find((d) => d.id === activeDealId) ?? null
    : null;

  function handleDragStart(event: DragStartEvent) {
    setActiveDealId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setActiveDealId(null);
    const { active, over } = event;
    if (!over) return;
    const dealId = String(active.id);
    const targetStageId = String(over.id);

    const deal = deals.find((d) => d.id === dealId);
    if (!deal || deal.stage_id === targetStageId) return;
    if (!sortedStages.some((s) => s.id === targetStageId)) return;

    onDealMoved(dealId, targetStageId);
  }

  function handleDragCancel() {
    setActiveDealId(null);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCorners}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      {/* snap-x + snap-mandatory on mobile so swipes land the next
          stage cleanly at the viewport edge instead of mid-column.
          Disabled on lg+ where snapping would interfere with the
          natural layout. The board can still overflow horizontally on
          lg+ once a pipeline has many stages (columns keep a 260px
          min-width), so a thin scrollbar stays visible on desktop. */}
      <div className="pipeline-scroll flex snap-x snap-mandatory gap-3 overflow-x-auto pb-4 lg:snap-none">
        {sortedStages.map((stage) => {
          const stageDeals = dealsByStage.get(stage.id) ?? [];
          // What can still close: won and lost deals stay out (C5).
          const totalValue = openTotal(stageDeals);
          return (
            <StageColumn
              key={stage.id}
              stage={stage}
              deals={stageDeals}
              totalValue={totalValue}
              currency={defaultCurrency}
              stages={sortedStages}
              onAddDeal={onAddDeal}
              onEditDeal={onEditDeal}
              onDealMoved={onDealMoved}
              extras={extras}
              nowMs={nowMs}
            />
          );
        })}
      </div>

      <DragOverlay
        dropAnimation={{
          duration: 200,
          easing: "cubic-bezier(0.2, 0, 0, 1)",
        }}
      >
        {activeDeal ? (
          <div className="opacity-90">
            <DealCard
              deal={activeDeal}
              stage={
                sortedStages.find((s) => s.id === activeDeal.stage_id) ?? null
              }
              onEdit={() => {}}
              isOverlay
              age={stageAge(
                activeDeal,
                sortedStages.find((s) => s.id === activeDeal.stage_id) ?? null,
                new Date(nowMs),
              )}
            />
          </div>
        ) : null}
      </DragOverlay>

      <style jsx>{`
        .pipeline-scroll {
          scroll-behavior: smooth;
        }
        /* On touch devices the peek/snap layout already signals there's
           more to swipe, so the scrollbar is hidden for a clean look.
           On desktop (mouse) the board can overflow with many stages
           and there is no peek hint, so keep a thin, themed scrollbar
           visible to make the overflow discoverable and usable. */
        @media (hover: none), (pointer: coarse) {
          .pipeline-scroll::-webkit-scrollbar {
            height: 0;
            display: none;
          }
          .pipeline-scroll {
            scrollbar-width: none;
          }
        }
        @media (hover: hover) and (pointer: fine) {
          .pipeline-scroll {
            scrollbar-width: thin;
            scrollbar-color: var(--border) transparent;
          }
          .pipeline-scroll::-webkit-scrollbar {
            height: 8px;
          }
          .pipeline-scroll::-webkit-scrollbar-track {
            background: transparent;
          }
          .pipeline-scroll::-webkit-scrollbar-thumb {
            background-color: var(--border);
            border-radius: 9999px;
          }
          .pipeline-scroll::-webkit-scrollbar-thumb:hover {
            background-color: var(--muted-foreground);
          }
        }
      `}</style>
    </DndContext>
  );
}

function StageColumn({
  stage,
  deals,
  totalValue,
  currency,
  stages,
  onAddDeal,
  onEditDeal,
  onDealMoved,
  extras,
  nowMs,
}: {
  stage: PipelineStage;
  deals: Deal[];
  totalValue: number;
  currency: string;
  /** Every stage of the funnel, in order (the right-click "Mover para"). */
  stages: PipelineStage[];
  onAddDeal: (stageId: string) => void;
  onEditDeal: (deal: Deal) => void;
  onDealMoved: (dealId: string, newStageId: string) => void;
  extras?: FunilExtras;
  nowMs: number;
}) {
  const staleCount = deals.filter((d) => stageAge(d, stage, new Date(nowMs))?.stale).length;
  const t = useTranslations("Pipelines.board");
  const { setNodeRef, isOver } = useDroppable({ id: stage.id });

  return (
    // On mobile each column is `w-[85vw]` (with a reasonable min/max)
    // so the next column's edge peeks in — a "there's more here" hint.
    // snap-start lands each column cleanly when swiping. On lg+ we
    // restore the flex-1 share-the-row behavior. The droppable ref is
    // on the inner messages region below — intentionally NOT here, so
    // a drag over the column header doesn't highlight the whole column.
    <div className="flex w-[85vw] min-w-[260px] max-w-[320px] shrink-0 snap-start flex-col rounded-xl border border-border bg-card/60 p-4 lg:w-auto lg:max-w-none lg:flex-1 lg:basis-[260px] lg:shrink lg:snap-none">
      {/* 3px colored top border — sits above the column's padding */}
      <div
        className="-mx-4 -mt-4 h-[3px] rounded-t-xl"
        style={{ backgroundColor: stage.color }}
      />
      <div className="flex items-center justify-between pt-3">
        <h3 className="truncate text-sm font-semibold text-foreground">
          {stage.name}
        </h3>
        <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
          {deals.length}
        </span>
      </div>
      <p className="text-xs text-muted-foreground" title="Soma dos negócios em aberto (ganhos e perdidos ficam de fora)">
        {formatCurrency(totalValue, currency)} em aberto
        {staleCount > 0 ? (
          <span className="ml-1.5 text-red-600 dark:text-red-400" title={`Parados há mais de ${stage.stale_after_days ?? 7} dias`}>
            · {staleCount} parado{staleCount > 1 ? "s" : ""}
          </span>
        ) : null}
      </p>

      <div
        ref={setNodeRef}
        className={`mt-3 flex flex-1 flex-col gap-2 rounded-lg transition-all ${
          isOver
            ? "bg-primary/5 outline outline-2 outline-dashed outline-primary outline-offset-2"
            : ""
        }`}
      >
        {deals.length === 0 ? (
          <div className="flex flex-1 items-center justify-center rounded-lg border-2 border-dashed border-border py-10 text-xs text-muted-foreground">
            {t("dropDealHere")}
          </div>
        ) : (
          deals.map((deal) => (
            <DraggableDealCard
              key={deal.id}
              deal={deal}
              stage={stage}
              stages={stages}
              onEdit={onEditDeal}
              onMove={onDealMoved}
              age={stageAge(deal, stage, new Date(nowMs))}
              nextTask={extras?.nextTask.get(deal.id) ?? null}
              conversationId={
                deal.conversation_id ?? (deal.contact_id ? extras?.convByContact.get(deal.contact_id) : null) ?? null
              }
            />
          ))
        )}
      </div>

      <Button
        variant="ghost"
        size="sm"
        onClick={() => onAddDeal(stage.id)}
        className="mt-3 w-full justify-start border border-dashed border-border bg-transparent text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground"
      >
        <Plus className="mr-1 h-3 w-3" />
        {t("addDeal")}
      </Button>
    </div>
  );
}

function DraggableDealCard({
  deal,
  stage,
  stages,
  onEdit,
  onMove,
  age,
  nextTask,
  conversationId,
}: {
  deal: Deal;
  stage: PipelineStage;
  stages: PipelineStage[];
  onEdit: (deal: Deal) => void;
  onMove: (dealId: string, newStageId: string) => void;
  age: ReturnType<typeof stageAge>;
  nextTask: { title: string; due_at: string | null } | null;
  conversationId: string | null;
}) {
  const router = useRouter();
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: deal.id,
  });

  // Right-click: the same things the card already does (open it, open the
  // conversation, drag to another stage). The menu wraps the draggable from
  // outside, so a press inside the menu (rendered in a portal, but still a
  // React child of whatever wraps it) never reaches the drag listeners or
  // the card's click. A right-click never starts a drag: dnd-kit's pointer
  // sensor only picks up the main button.
  return (
    <ItemContextMenu
      actions={[
        { label: "Abrir negócio", icon: Pencil, onSelect: () => onEdit(deal) },
        !!conversationId && {
          label: "Abrir conversa",
          icon: MessageSquare,
          onSelect: () => router.push(`/inbox?c=${conversationId}`),
        },
        "separator",
        ...stages
          .filter((s) => s.id !== stage.id)
          .map((s) => ({
            label: `Mover para ${s.name}`,
            icon: ArrowRight,
            onSelect: () => onMove(deal.id, s.id),
          })),
      ]}
    >
      <div
        ref={setNodeRef}
        {...listeners}
        {...attributes}
        style={{ opacity: isDragging ? 0.3 : 1, touchAction: "none" }}
      >
        <DealCard
          deal={deal}
          stage={stage}
          onEdit={onEdit}
          age={age}
          nextTask={nextTask}
          conversationId={conversationId}
        />
      </div>
    </ItemContextMenu>
  );
}
