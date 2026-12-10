import { useState } from "react";

import type { RevisionNamespace, RevisionPage } from "@impactlens/shared";

import { Icon } from "./icons";

export type RevisionChoice = { kind: "branch" | "tag" | "commit" | "name"; value: string };
export type RevisionList = RevisionPage & { loading: boolean; error: string | null };

const prefixes = { branch: "refs/heads/", tag: "refs/tags/", commit: "", name: "" };

export function revisionInput({ kind, value }: RevisionChoice) {
  return prefixes[kind] + value.trim();
}

export function RevisionPicker({
  side,
  choice,
  onChange,
  lists,
  load,
}: {
  side: "Base" | "Head";
  choice: RevisionChoice;
  onChange: (choice: RevisionChoice) => void;
  lists: Record<RevisionNamespace, RevisionList>;
  load: (namespace: RevisionNamespace, page: number) => void;
}) {
  const [search, setSearch] = useState("");
  const namespace = choice.kind === "branch" ? "branches" : choice.kind === "tag" ? "tags" : null;
  const list = namespace ? lists[namespace] : null;
  const id = side.toLowerCase();
  const matches =
    list?.names.filter((name) => name.toLowerCase().includes(search.trim().toLowerCase())) ?? [];
  // Keep the selected value visible while filtering the available choices.
  const options =
    choice.value && !matches.includes(choice.value) ? [choice.value, ...matches] : matches;

  return (
    <div className="field revision-picker">
      <label htmlFor={`${id}-revision-kind`} className="revision-title">
        <Icon name="branch" /> {side} revision<span className="sr-only"> type</span>
      </label>
      <select
        id={`${id}-revision-kind`}
        value={choice.kind}
        onChange={(event) => {
          const kind = event.target.value as RevisionChoice["kind"];
          setSearch("");
          onChange({ kind, value: "" });
        }}
      >
        <option value="branch">Branch</option>
        <option value="tag">Tag</option>
        <option value="commit">Commit SHA</option>
        <option value="name">Enter a revision manually</option>
      </select>
      {list && namespace ? (
        <>
          <label htmlFor={`${id}-revision-search`} className="sr-only">
            Search {side.toLowerCase()} {namespace}
          </label>
          <div className="field-input">
            <Icon name="search" />
            <input
              id={`${id}-revision-search`}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.preventDefault();
              }}
              placeholder={`Search loaded ${namespace}`}
              autoComplete="off"
              spellCheck={false}
              maxLength={255}
            />
          </div>
          <label htmlFor={`${id}-revision`} className="sr-only">
            {side} {choice.kind}
          </label>
          <select
            id={`${id}-revision`}
            value={choice.value}
            required
            onChange={(event) => {
              onChange({ ...choice, value: event.target.value });
            }}
          >
            <option value="">Select a {choice.kind}</option>
            {options.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
          {list.loading ? (
            <p className="field-help" role="status">
              Loading {namespace}…
            </p>
          ) : list.error ? (
            <p className="field-help" role="alert">
              {list.error}
            </p>
          ) : (
            matches.length === 0 && (
              <p className="field-help" role="status">
                {search.trim()
                  ? "No matches in loaded revisions."
                  : `No ${namespace} available on the loaded pages.`}
              </p>
            )
          )}
          {list.nextPage !== null && (
            <button
              type="button"
              className="button button-secondary"
              disabled={list.loading}
              onClick={() => {
                load(namespace, list.nextPage ?? 1);
              }}
            >
              {list.error ? `Retry loading ${namespace}` : `Load more ${namespace}`}
            </button>
          )}
          {list.limited && (
            <p className="field-help">
              Showing up to 100 {namespace}. Use manual entry for another revision.
            </p>
          )}
        </>
      ) : (
        <>
          <label htmlFor={`${id}-revision`}>
            {side} {choice.kind === "commit" ? "commit SHA" : "revision"}
          </label>
          <input
            id={`${id}-revision`}
            value={choice.value}
            onChange={(event) => {
              onChange({ ...choice, value: event.target.value });
            }}
            placeholder={
              choice.kind === "commit" ? "Full 40-character SHA" : "Branch, tag, or full commit SHA"
            }
            pattern={choice.kind === "commit" ? "[a-fA-F0-9]{40}" : undefined}
            required
            maxLength={choice.kind === "commit" ? 40 : 255}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </>
      )}
    </div>
  );
}
