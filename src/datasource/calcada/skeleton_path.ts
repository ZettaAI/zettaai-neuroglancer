/**
 * @license
 * Copyright 2026 Zetta AI
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *      http://www.apache.org/licenses/LICENSE-2.0
 */

/**
 * Path of a segment's skeleton below the meshing URL; without `timestampMs`
 * (epoch milliseconds), of its latest skeleton.
 */
export function buildSkeletonPath(
  rootId: bigint,
  branchId: number,
  timestampMs?: number,
): string {
  const query: string[] = [];
  if (branchId > 0) query.push(`branch_id=${branchId}`);
  if (timestampMs) query.push(`timestamp=${timestampMs / 1000}`);
  const path = `/skeleton/${rootId}`;
  return query.length > 0 ? `${path}?${query.join("&")}` : path;
}
