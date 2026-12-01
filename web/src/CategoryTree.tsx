import { useId, useMemo, useState } from "react";
import type { CSSProperties } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { TurnoverOptions } from "./api";

type Category = TurnoverOptions["categories"][number];

export type CategoryHierarchy = {
  options: Category[];
  parents: Map<string, string>;
  children: Map<string | undefined, Category[]>;
};

export function categoryHierarchy(options: Category[]): CategoryHierarchy {
  const keys = new Set(options.map(({ key }) => key));
  const parents = new Map<string, string>();
  for (const { key, parentKey } of options) {
    if (parentKey != null && keys.has(parentKey)) parents.set(key, parentKey);
  }

  const resolved = new Set<string>();
  const path = new Set<string>();
  for (const { key } of options) {
    let cursor: string | undefined = key;
    while (cursor !== undefined && !resolved.has(cursor)) {
      if (path.has(cursor)) {
        // Leave every member of a cycle selectable at the root without inventing a parent.
        let cycleKey = cursor;
        do {
          const next = parents.get(cycleKey)!;
          parents.delete(cycleKey);
          cycleKey = next;
        } while (cycleKey !== cursor);
        break;
      }
      path.add(cursor);
      cursor = parents.get(cursor);
    }
    for (const visited of path) resolved.add(visited);
    path.clear();
  }

  const children = new Map<string | undefined, Category[]>();
  for (const option of options) {
    const parent = parents.get(option.key);
    const group = children.get(parent);
    if (group) group.push(option);
    else children.set(parent, [option]);
  }
  return { options, parents, children };
}

export function categoryRequestKeys(hierarchy: CategoryHierarchy, values: string[]) {
  if (values.length < 2) return values;
  const selected = new Set(values);
  return values.filter(key => {
    for (let parent = hierarchy.parents.get(key); parent !== undefined; parent = hierarchy.parents.get(parent)) {
      if (selected.has(parent)) return false;
    }
    return true;
  });
}

type CategoryView = {
  children: CategoryHierarchy["children"];
  visible: Set<string> | null;
  expanded: Set<string>;
  selected: Set<string>;
  partial: Set<string>;
  toggle: (key: string) => void;
  select: (key: string, checked: boolean) => void;
};

function CategoryBranch({ option, view, depth, inherited }: {
  option: Category; view: CategoryView; depth: number; inherited?: Category;
}) {
  const id = useId();
  const children = view.children.get(option.key);
  const hasChildren = children?.some(child => !view.visible || view.visible.has(child.key)) ?? false;
  const open = hasChildren && (view.visible !== null || view.expanded.has(option.key));
  const checked = view.selected.has(option.key);
  const Chevron = open ? ChevronDown : ChevronRight;
  return <li>
    <div className="turnover-category-row" style={{ "--turnover-category-indent": `${depth * 16}px` } as CSSProperties}>
      {hasChildren && !view.visible
        ? <button type="button" className="turnover-category-toggle" aria-expanded={open} aria-controls={`${id}-children`}
            aria-label={`${open ? "Свернуть" : "Раскрыть"} «${option.name}»`} onClick={() => view.toggle(option.key)}>
          <Chevron size={16} aria-hidden="true" />
        </button>
        : <span className="turnover-category-toggle-space" aria-hidden="true">{hasChildren && <Chevron size={16} />}</span>}
      <label className="turnover-category-choice">
        <input type="checkbox" checked={checked || Boolean(inherited)} disabled={Boolean(inherited)}
          ref={input => { if (input) input.indeterminate = !checked && !inherited && view.partial.has(option.key); }}
          aria-labelledby={`${id}-label`} aria-describedby={inherited ? `${id}-included` : undefined}
          onChange={event => view.select(option.key, event.target.checked)} />
        <span><span id={`${id}-label`}>{option.name}</span>{inherited && <small id={`${id}-included`}>Включена через «{inherited.name}»</small>}</span>
      </label>
    </div>
    {hasChildren && <ul id={`${id}-children`} role="list" hidden={!open}>
      {open && children?.map(child => (!view.visible || view.visible.has(child.key)) &&
        <CategoryBranch key={child.key} option={child} view={view} depth={depth + 1} inherited={inherited ?? (checked ? option : undefined)} />)}
    </ul>}
  </li>;
}

export function CategoryChoices({ hierarchy, term, values, onChange }: {
  hierarchy: CategoryHierarchy; term: string; values: string[]; onChange: (values: string[]) => void;
}) {
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const { selected, partial } = useMemo(() => {
    const partial = new Set<string>();
    for (const key of values) {
      for (let parent = hierarchy.parents.get(key); parent !== undefined && !partial.has(parent); parent = hierarchy.parents.get(parent)) {
        partial.add(parent);
      }
    }
    return { selected: new Set(values), partial };
  }, [hierarchy, values]);
  const { visible, match } = useMemo(() => {
    if (!term) return { visible: null, match: false };
    const visible = new Set<string>();
    function reveal(key: string) {
      for (let current: string | undefined = key; current !== undefined && !visible.has(current); current = hierarchy.parents.get(current)) {
        visible.add(current);
      }
    }
    let match = false;
    for (const { key, name } of hierarchy.options) {
      if (`${name} ${key}`.toLocaleLowerCase("ru-RU").includes(term)) {
        reveal(key);
        match = true;
      }
    }
    for (const key of values) reveal(key);
    return { visible, match };
  }, [hierarchy, term, values]);

  if (!hierarchy.options.length) return null;
  const view: CategoryView = {
    children: hierarchy.children, visible, expanded, selected, partial,
    toggle(key) {
      setExpanded(previous => {
        const next = new Set(previous);
        if (!next.delete(key)) next.add(key);
        return next;
      });
    },
    select(key, checked) {
      onChange(checked ? [...values, key] : values.filter(value => value !== key));
    }
  };
  return <>
    {term && !match && <p className="turnover-note" role="status">Ничего не найдено. Измените поиск — выбранные значения сохранятся.</p>}
    <ul className="turnover-checkbox-list turnover-category-tree" role="list">
      {hierarchy.children.get(undefined)?.map(option => (!visible || visible.has(option.key)) &&
        <CategoryBranch key={option.key} option={option} view={view} depth={0} />)}
    </ul>
  </>;
}
