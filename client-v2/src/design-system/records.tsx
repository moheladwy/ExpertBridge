"use client";

import React, { type ReactNode, useId } from "react";

export interface RecordSurfaceProps {
  id?: string;
  className?: string;
  lang?: string;
  dir?: "ltr" | "rtl" | "auto";
  disabled?: boolean;
  loading?: boolean;
  loadingLabel?: string;
  /** Gallery-only simulation; actual interactions use native pseudo-classes. */
  "data-state"?: "hover" | "pressed" | "focus";
}

function surface(
  family: "Card" | "List" | "Table" | "Media" | "Notification",
  props: RecordSurfaceProps,
  fallback?: "error" | "unread",
) {
  return {
    id: props.id,
    lang: props.lang,
    dir: props.dir,
    className: [
      "span-rec-surface",
      `span-rec-${family.toLowerCase()}`,
      props.className,
    ]
      .filter(Boolean)
      .join(" "),
    "data-span": family,
    "data-state": props.loading
      ? "loading"
      : props.disabled
        ? "disabled"
        : (props["data-state"] ?? fallback),
  };
}

interface OpenProps {
  href?: string;
  onOpen?: () => void;
  disabled?: boolean;
}

function RecordAction({
  href,
  onOpen,
  disabled,
  descriptionId,
  children,
}: OpenProps & { children: ReactNode; descriptionId?: string }) {
  if (href) {
    return (
      <a
        className="span-rec-hit"
        href={disabled ? undefined : href}
        role={disabled ? "link" : undefined}
        aria-disabled={disabled || undefined}
        aria-describedby={descriptionId}
        onClick={disabled ? undefined : onOpen}
      >
        {children}
      </a>
    );
  }
  if (onOpen) {
    return (
      <button
        className="span-rec-hit"
        type="button"
        disabled={disabled}
        aria-describedby={descriptionId}
        onClick={onOpen}
      >
        {children}
      </button>
    );
  }
  return <>{children}</>;
}

function LoadingBlock({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="span-rec-loading" role="status">
      <span>{label}</span>
      <div className="span-rec-skeleton" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

export interface CardProps extends RecordSurfaceProps, OpenProps {
  heading: ReactNode;
  headingLevel?: 2 | 3 | 4 | 5 | 6;
  eyebrow?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}

export function Card(props: CardProps) {
  const {
    heading,
    headingLevel = 3,
    eyebrow,
    meta,
    href,
    onOpen,
    actions,
    children,
    disabled,
    loading,
    loadingLabel,
  } = props;
  const Heading = `h${headingLevel}` as const;
  return (
    <article {...surface("Card", props)}>
      {loading ? (
        <LoadingBlock label={loadingLabel} />
      ) : (
        <>
          {eyebrow != null && (
            <div className="span-rec-eyebrow">
              <bdi>{eyebrow}</bdi>
            </div>
          )}
          <Heading className="span-rec-heading">
            <RecordAction href={href} onOpen={onOpen} disabled={disabled}>
              <bdi>{heading}</bdi>
            </RecordAction>
          </Heading>
          {meta != null && (
            <div className="span-rec-meta">
              <bdi>{meta}</bdi>
            </div>
          )}
          {children != null && <div className="span-rec-body">{children}</div>}
          {actions != null && (
            <div className="span-rec-actions" inert={disabled || undefined}>
              {actions}
            </div>
          )}
        </>
      )}
    </article>
  );
}

interface CollectionFeedback {
  empty?: ReactNode;
  error?: ReactNode;
  onRetry?: () => void;
  retryLabel?: string;
}

function Control({
  children,
  onClick,
  disabled,
  busy,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
}) {
  return (
    <button
      type="button"
      className="span-rec-control"
      disabled={disabled}
      aria-disabled={busy || undefined}
      onClick={busy ? undefined : onClick}
    >
      {children}
    </button>
  );
}

function CollectionMessage({
  loading,
  loadingLabel,
  error,
  empty,
  hasItems,
}: CollectionFeedback & {
  loading?: boolean;
  loadingLabel?: string;
  hasItems: boolean;
}) {
  if (loading) {
    return hasItems ? (
      <div className="span-rec-message" role="status">
        {loadingLabel ?? "Loading…"}
      </div>
    ) : (
      <LoadingBlock label={loadingLabel} />
    );
  }
  if (error != null)
    return (
      <div className="span-rec-message span-rec-problem" role="alert">
        {error}
      </div>
    );
  if (!hasItems)
    return (
      <div className="span-rec-message" role="status">
        {empty ?? "No results."}
      </div>
    );
  return null;
}

function RowContent({
  title,
  meta,
  avatar,
  descriptionId,
  ...open
}: OpenProps & {
  title: ReactNode;
  meta?: ReactNode;
  avatar?: ReactNode;
  descriptionId?: string;
}) {
  return (
    <>
      {avatar != null && (
        <span className="span-rec-avatar" aria-hidden="true">
          {avatar}
        </span>
      )}
      <div className="span-rec-row-text">
        <div className="span-rec-row-title">
          <RecordAction {...open} descriptionId={descriptionId}>
            <bdi>{title}</bdi>
          </RecordAction>
        </div>
        {meta != null && (
          <div className="span-rec-meta" id={descriptionId}>
            <bdi>{meta}</bdi>
          </div>
        )}
      </div>
    </>
  );
}

export interface ListItem extends OpenProps {
  id: string | number;
  heading: ReactNode;
  meta?: ReactNode;
  /** Decorative initials or artwork; the heading identifies the record. */
  avatar?: ReactNode;
}

export interface ListProps extends RecordSurfaceProps, CollectionFeedback {
  items: readonly ListItem[];
  label?: string;
  cursor?: string | null;
  hasNextPage?: boolean;
  onLoadMore?: (cursor: string | null) => void;
  loadMoreLabel?: string;
}

export function List(props: ListProps) {
  const {
    items,
    label,
    cursor = null,
    hasNextPage,
    onLoadMore,
    loadMoreLabel = "Load more",
    error,
    onRetry,
    retryLabel = "Retry",
    loading,
    disabled,
  } = props;
  const hasItems = items.length > 0;
  const retrying = !loading && error != null;
  const action = retrying
    ? onRetry
    : hasNextPage && onLoadMore
      ? () => {
          onLoadMore(cursor);
        }
      : undefined;
  return (
    <div {...surface("List", props, error != null ? "error" : undefined)}>
      {hasItems && (
        <ul
          className="span-rec-list-items"
          role="list"
          aria-label={label}
          aria-busy={loading || undefined}
        >
          {items.map(
            ({
              id,
              heading,
              meta,
              avatar,
              href,
              onOpen,
              disabled: itemDisabled,
            }) => (
              <li
                className="span-rec-row"
                key={id}
                data-disabled={itemDisabled || undefined}
              >
                <RowContent
                  title={heading}
                  meta={meta}
                  avatar={avatar}
                  href={href}
                  onOpen={onOpen}
                  disabled={disabled || itemDisabled}
                />
              </li>
            ),
          )}
        </ul>
      )}
      <CollectionMessage {...props} hasItems={hasItems} />
      {action && (
        <div className="span-rec-footer">
          <Control onClick={action} disabled={disabled} busy={loading}>
            {retrying ? retryLabel : loadMoreLabel}
          </Control>
        </div>
      )}
    </div>
  );
}

export interface TableColumn<Row> {
  id: string;
  /** Noninteractive column heading. Use label to override its repeated phone text. */
  header: ReactNode;
  label?: string;
  render: (row: Row) => ReactNode;
  rowHeader?: boolean;
  sortable?: boolean;
  align?: "start" | "center" | "end";
  tone?: "accent";
}

export interface TableSort {
  columnId: string;
  direction: "ascending" | "descending";
}

export interface TablePagination {
  /** One-based current page. */
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}

export interface TableProps<Row>
  extends RecordSurfaceProps, CollectionFeedback {
  rows: readonly Row[];
  columns: readonly TableColumn<Row>[];
  rowKey: (row: Row) => string | number;
  caption?: string;
  sort?: TableSort;
  onSort?: (sort: TableSort) => void;
  /** Optional controlled filter controls. Filtering is owned by the caller. */
  filter?: ReactNode;
  pagination?: TablePagination;
}

export function Table<Row>(props: TableProps<Row>) {
  const {
    rows,
    columns,
    rowKey,
    caption = "Records",
    sort,
    onSort,
    filter,
    pagination,
    loading,
    disabled,
    error,
    onRetry,
    retryLabel = "Retry",
  } = props;
  const tableId = useId();
  const headerId = (index: number) => `${tableId}-col-${index}`;
  const rowHeaderIndex = Math.max(
    0,
    columns.findIndex((column) => column.rowHeader),
  );
  const hasItems = rows.length > 0 && columns.length > 0;
  const hasSortControls = !!onSort && columns.some((column) => column.sortable);
  const hasError = error != null;
  return (
    <div {...surface("Table", props, hasError ? "error" : undefined)}>
      {filter != null && (
        <div className="span-rec-filter" inert={disabled || undefined}>
          {filter}
        </div>
      )}
      {hasItems && (
        // Explicit roles preserve the accessible table when phone CSS restacks the native elements.
        <table
          className="span-rec-table-grid"
          role="table"
          aria-busy={loading || undefined}
        >
          <caption className="span-rec-visually-hidden">{caption}</caption>
          <thead
            role="rowgroup"
            data-sort-controls={hasSortControls || undefined}
          >
            <tr role="row">
              {columns.map((column, index) => {
                const direction =
                  sort?.columnId === column.id ? sort.direction : undefined;
                return (
                  <th
                    key={column.id}
                    role="columnheader"
                    scope="col"
                    id={headerId(index)}
                    aria-sort={direction}
                    data-align={column.align}
                  >
                    {onSort && column.sortable ? (
                      <Control
                        disabled={disabled}
                        busy={loading || hasError}
                        onClick={() => {
                          onSort({
                            columnId: column.id,
                            direction:
                              direction === "ascending"
                                ? "descending"
                                : "ascending",
                          });
                        }}
                      >
                        <bdi>{column.header}</bdi>
                        {direction && (
                          <span aria-hidden="true">
                            {" "}
                            {direction === "ascending" ? "↑" : "↓"}
                          </span>
                        )}
                      </Control>
                    ) : (
                      <bdi>{column.header}</bdi>
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {rows.map((row, rowIndex) => {
              const rowHeaderId = `${tableId}-row-${rowIndex}`;
              return (
                <tr role="row" key={rowKey(row)}>
                  {columns.map((column, index) => {
                    const value = (
                      <bdi className="span-rec-cell-value">
                        {column.render(row)}
                      </bdi>
                    );
                    if (index === rowHeaderIndex) {
                      return (
                        <th
                          key={column.id}
                          role="rowheader"
                          scope="row"
                          id={rowHeaderId}
                          headers={headerId(index)}
                          data-align={column.align}
                        >
                          {value}
                        </th>
                      );
                    }
                    return (
                      <td
                        key={column.id}
                        role="cell"
                        headers={`${headerId(index)} ${rowHeaderId}`}
                        data-align={column.align}
                        data-tone={column.tone}
                      >
                        <bdi className="span-rec-cell-label" aria-hidden="true">
                          {column.label ?? column.header}
                        </bdi>
                        {value}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <CollectionMessage {...props} hasItems={hasItems} />
      {!loading && hasError && onRetry && (
        <div className="span-rec-footer">
          <Control disabled={disabled} onClick={onRetry}>
            {retryLabel}
          </Control>
        </div>
      )}
      {pagination && pagination.pageCount > 0 && (hasItems || loading) && (
        <nav
          className="span-rec-footer span-rec-pagination"
          aria-label="Table pagination"
        >
          <Control
            disabled={disabled || pagination.page <= 1}
            busy={loading || hasError}
            onClick={() => {
              pagination.onPageChange(pagination.page - 1);
            }}
          >
            Previous
          </Control>
          <span className="span-rec-meta" aria-live="polite">
            Page {pagination.page} of {pagination.pageCount}
          </span>
          <Control
            disabled={disabled || pagination.page >= pagination.pageCount}
            busy={loading || hasError}
            onClick={() => {
              pagination.onPageChange(pagination.page + 1);
            }}
          >
            Next
          </Control>
        </nav>
      )}
    </div>
  );
}

export interface NotificationProps extends OpenProps, RecordSurfaceProps {
  heading: ReactNode;
  time: ReactNode;
  unread?: boolean;
  avatar?: ReactNode;
}
export function Notification(props: NotificationProps) {
  const {
    heading,
    time,
    unread,
    avatar,
    loading,
    loadingLabel,
    href,
    onOpen,
    disabled,
  } = props;
  const id = useId();
  return (
    <article {...surface("Notification", props, unread ? "unread" : undefined)}>
      {loading ? (
        <LoadingBlock label={loadingLabel} />
      ) : (
        <div className="span-rec-row">
          <RowContent
            title={heading}
            avatar={avatar}
            href={href}
            onOpen={onOpen}
            disabled={disabled}
            descriptionId={id}
            meta={
              <>
                {unread ? "Unread · " : null}
                {time}
              </>
            }
          />
        </div>
      )}
    </article>
  );
}
export interface MediaProps
  extends
    RecordSurfaceProps,
    Pick<CollectionFeedback, "error" | "onRetry" | "retryLabel"> {
  src?: string;
  alt: string;
  caption?: ReactNode;
  aspectRatio?: string;
}
function MediaSource({
  src,
  alt,
  aspectRatio = "296 / 80",
  disabled,
  error,
  onRetry,
  retryLabel = "Retry",
}: MediaProps) {
  const [failed, setFailed] = React.useState(false);
  const missing = failed || !src || error != null;
  return (
    <>
      <div className="span-rec-preview" style={{ aspectRatio }}>
        {missing ? (
          <span role="alert">{error ?? "Image unavailable"}</span>
        ) : (
          // The source may be a short-lived object URL owned by the caller, not an optimizer endpoint.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt={alt}
            onError={() => {
              setFailed(true);
            }}
          />
        )}
      </div>
      {missing && (onRetry || (src && failed)) ? (
        <Control
          disabled={disabled}
          onClick={() => {
            setFailed(false);
            onRetry?.();
          }}
        >
          {retryLabel}
        </Control>
      ) : null}
    </>
  );
}
export function Media(props: MediaProps) {
  const id = useId();
  return (
    <figure
      {...surface("Media", props, props.error ? "error" : undefined)}
      aria-labelledby={!props.loading && props.caption != null ? id : undefined}
    >
      {props.loading ? (
        <LoadingBlock label={props.loadingLabel} />
      ) : (
        <MediaSource key={props.src} {...props} />
      )}
      {!props.loading && props.caption != null && (
        <figcaption id={id}>{props.caption}</figcaption>
      )}
    </figure>
  );
}
