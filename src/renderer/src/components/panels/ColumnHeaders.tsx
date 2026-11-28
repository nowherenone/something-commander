import React from 'react'
import type { SortConfig, SortField } from '../../utils/sort'
import styles from '../../styles/file-list.module.css'

interface ColumnHeadersProps {
  sortConfig: SortConfig
  onSort: (field: SortField) => void
}

const COLUMNS: Array<{ field: SortField; label: string; className: string }> = [
  { field: 'name', label: 'Name', className: styles.colName },
  { field: 'extension', label: 'Ext', className: styles.colExt },
  { field: 'size', label: 'Size', className: styles.colSize },
  { field: 'modifiedAt', label: 'Date', className: styles.colDate }
]

export function ColumnHeaders({ sortConfig, onSort }: ColumnHeadersProps): React.JSX.Element {
  return (
    <div className={styles.headerRow} role="row">
      {COLUMNS.map((col) => (
        <div
          key={col.field}
          className={`${col.className} ${styles.headerCell}`}
          role="columnheader"
          aria-sort={
            sortConfig.field === col.field
              ? sortConfig.direction === 'asc'
                ? 'ascending'
                : 'descending'
              : undefined
          }
          onClick={() => onSort(col.field)}
        >
          <span className={styles.headerLabel}>{col.label}</span>
          {sortConfig.field === col.field && (
            <svg
              className={styles.sortArrow}
              data-direction={sortConfig.direction}
              width="8"
              height="8"
              viewBox="0 0 8 8"
              fill="none"
              aria-hidden="true"
            >
              <path
                d="M1 5.25 4 2.25l3 3"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </div>
      ))}
    </div>
  )
}
