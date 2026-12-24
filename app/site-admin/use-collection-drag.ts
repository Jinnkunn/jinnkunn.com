"use client";

import { useState, type DragEvent } from "react";
import type { DropPlacement } from "./site-admin-structured-collection-model";

// Not text/plain: an entry let go over a text field would leave its ID there.
const DRAG_TYPE = "application/x-collection-entry";

/** Moves an entry of a list by dragging it above or below another one. */
export function useCollectionDrag({ disabled, onMove }: {
  disabled: boolean;
  onMove: (sourceId: string, targetId: string, placement: DropPlacement) => void;
}) {
  const [sourceId, setSourceId] = useState("");
  const [drop, setDrop] = useState<{ id: string; placement: DropPlacement } | null>(null);
  const end = () => {
    setSourceId("");
    setDrop(null);
  };
  return {
    entryProps: (id: string) => ({
      dragging: sourceId === id,
      dropTarget: drop?.id === id ? drop.placement : undefined,
      dragDisabled: disabled,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(DRAG_TYPE, id);
        setSourceId(id);
      },
      onDragEnd: end,
      onDragOver: (placement: DropPlacement) => {
        if (sourceId && (drop?.id !== id || drop.placement !== placement)) setDrop({ id, placement });
      },
    }),
    // For the whole list, so that letting go in the gap between two entries counts as well.
    listProps: {
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!sourceId || !event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "move";
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (!sourceId || !event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        if (drop) onMove(sourceId, drop.id, drop.placement);
        end();
      },
    },
  };
}
