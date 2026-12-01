'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { TaxonomyEntry } from '@repo/core/schemas.ts';

export interface StyleGroup {
  label: string;
  entries: readonly TaxonomyEntry[];
}

interface Props {
  id: string;
  labelId: string;
  value: string;
  groups: readonly StyleGroup[];
  onChange: (slug: string) => void;
}

export function StylePicker({ id, labelId, value, groups, onChange }: Props) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const [panelStyle, setPanelStyle] = useState<CSSProperties>({});

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const flat = useMemo(() => groups.flatMap((group) => group.entries), [groups]);
  const indexBySlug = useMemo(
    () => new Map(flat.map((entry, index) => [entry.slug, index])),
    [flat],
  );
  const selectedIndex = flat.findIndex((entry) => entry.slug === value);
  const selected = selectedIndex >= 0 ? flat[selectedIndex] : flat[0];
  const selectedGroup = groups.find((group) =>
    group.entries.some((entry) => entry.slug === selected?.slug),
  );
  const listboxId = `${id}-listbox`;

  const positionPanel = useCallback((): void => {
    const trigger = triggerRef.current;
    if (trigger === null) return;

    const rect = trigger.getBoundingClientRect();
    const gap = 6;
    const edge = 12;
    const spaceBelow = window.innerHeight - rect.bottom - gap - edge;
    const spaceAbove = rect.top - gap - edge;
    const preferredHeight = Math.min(240, window.innerHeight * 0.55);
    const placeAbove = spaceBelow < Math.min(preferredHeight, 160) && spaceAbove > spaceBelow;
    const available = placeAbove ? spaceAbove : spaceBelow;
    const maxHeight = Math.max(64, Math.min(preferredHeight, available));
    const width = Math.min(Math.max(rect.width, 240), window.innerWidth - edge * 2);
    const left = Math.min(Math.max(edge, rect.left), window.innerWidth - width - edge);
    const next: CSSProperties = { left, width, maxHeight };

    if (placeAbove) {
      next.bottom = window.innerHeight - rect.top + gap;
    } else {
      next.top = rect.bottom + gap;
    }

    setPanelStyle(next);
  }, []);

  useEffect(() => {
    if (!open) return;

    const closeOnOutside = (event: PointerEvent): void => {
      if (
        rootRef.current !== null &&
        event.target instanceof Node &&
        !rootRef.current.contains(event.target)
      ) {
        setOpen(false);
      }
    };

    document.addEventListener('pointerdown', closeOnOutside);
    return () => document.removeEventListener('pointerdown', closeOnOutside);
  }, [open]);

  useEffect(() => {
    if (!open) return;

    const reposition = (event: Event): void => {
      if (
        event.type === 'scroll' &&
        event.target instanceof Node &&
        rootRef.current?.contains(event.target)
      ) {
        return;
      }
      positionPanel();
    };

    positionPanel();
    window.addEventListener('resize', reposition);
    window.addEventListener('scroll', reposition, true);

    return () => {
      window.removeEventListener('resize', reposition);
      window.removeEventListener('scroll', reposition, true);
    };
  }, [open, positionPanel]);

  useEffect(() => {
    if (!open) return;

    const index = selectedIndex >= 0 ? selectedIndex : 0;
    setActiveIndex(index);

    const frame = window.requestAnimationFrame(() => {
      const option = optionRefs.current[index];
      if (!option) return;
      option.focus();

      const panel = panelRef.current;
      const group = option.closest<HTMLElement>('.picker-group');
      const label = group?.querySelector<HTMLElement>('.picker-group-label');
      const optionBottom =
        group === null
          ? Number.POSITIVE_INFINITY
          : option.offsetTop - group.offsetTop + option.offsetHeight;

      if (
        panel !== null &&
        group !== null &&
        label !== null &&
        optionBottom <= panel.clientHeight
      ) {
        panel.scrollTop = group.offsetTop - panel.clientTop;
        return;
      }

      option.scrollIntoView({ block: 'nearest' });
    });

    return () => window.cancelAnimationFrame(frame);
  }, [open, selectedIndex]);

  function closeAndFocusTrigger(): void {
    setOpen(false);
    triggerRef.current?.focus();
  }

  function togglePicker(): void {
    if (open) {
      setOpen(false);
      return;
    }
    positionPanel();
    setOpen(true);
  }

  function choose(entry: TaxonomyEntry): void {
    onChange(entry.slug);
    closeAndFocusTrigger();
  }

  function moveTo(index: number): void {
    const next = Math.max(0, Math.min(flat.length - 1, index));
    setActiveIndex(next);
    optionRefs.current[next]?.focus();
  }

  function handleTriggerKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      positionPanel();
      setOpen(true);
    }
  }

  function handleOptionKeyDown(
    event: ReactKeyboardEvent<HTMLButtonElement>,
    index: number,
  ): void {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        moveTo(index + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        moveTo(index - 1);
        break;
      case 'Home':
        event.preventDefault();
        moveTo(0);
        break;
      case 'End':
        event.preventDefault();
        moveTo(flat.length - 1);
        break;
      case 'Escape':
        event.preventDefault();
        closeAndFocusTrigger();
        break;
      case 'Tab':
        setOpen(false);
        break;
    }
  }

  return (
    <div className="picker" ref={rootRef}>
      <button
        id={id}
        ref={triggerRef}
        type="button"
        className="picker-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listboxId}
        onClick={togglePicker}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className="picker-value">{selected?.displayName ?? 'Choose a style'}</span>
        {selected ? (
          <span className="picker-kind">
            {selectedGroup?.label === 'Contemporary genres' ? 'Genre' : 'Rhythm'}
          </span>
        ) : null}
        <span className="picker-caret" aria-hidden="true" />
      </button>

      {open ? (
        <div
          ref={panelRef}
          className="picker-panel"
          id={listboxId}
          role="listbox"
          aria-labelledby={labelId}
          style={panelStyle}
        >
          {groups.map((group) => {
            const groupId = `${id}-group-${group.label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

            return (
              <div className="picker-group" role="group" aria-labelledby={groupId} key={group.label}>
                <p className="picker-group-label" id={groupId}>
                  {group.label}
                </p>
                {group.entries.map((entry) => {
                  const index = indexBySlug.get(entry.slug) ?? 0;
                  const selectedOption = entry.slug === value;

                  return (
                    <button
                      key={entry.slug}
                      ref={(node) => {
                        optionRefs.current[index] = node;
                      }}
                      type="button"
                      role="option"
                      aria-selected={selectedOption}
                      tabIndex={index === activeIndex ? 0 : -1}
                      className="picker-option"
                      onClick={() => choose(entry)}
                      onPointerEnter={() => setActiveIndex(index)}
                      onKeyDown={(event) => handleOptionKeyDown(event, index)}
                    >
                      <span className="picker-option-name">{entry.displayName}</span>
                      <span className="picker-option-tempo data">
                        {entry.typicalTempoRange[0]}-{entry.typicalTempoRange[1]} bpm
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

