import React from 'react'

/**
 * A path that, when too long, is cut at the START ("…/day/other") with the
 * full path as a tooltip. Styling lives in global.css (`.path-tail`).
 */
export function TailPath({
  path,
  className,
  testId
}: {
  path: string
  className?: string
  testId?: string
}): React.JSX.Element {
  return (
    <span className={className ? `${className} path-tail` : 'path-tail'} title={path} data-testid={testId}>
      <bdi>{path}</bdi>
    </span>
  )
}
