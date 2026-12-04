/** Match two-point drawing: the larger displacement chooses horizontal or vertical. */
export function dragTranslation(anchor,start,pointer,shiftKey=false,bounds=null,margin=0) {
  const dx=pointer.x-start.x,dy=pointer.y-start.y;
  const axis=shiftKey?(Math.abs(dx)>=Math.abs(dy)?'x':'y'):null;
  const result={x:anchor.x+(axis==='y'?0:dx),y:anchor.y+(axis==='x'?0:dy)};
  // Keep the anchor in view. A zoomed or panned view may show a shape whose anchor is outside it: then
  // the grabbed spot stays in view instead, so the shape neither jumps nor stops short of the pointer.
  const visible=bounds&&anchor.x>=bounds.xMin&&anchor.x<=bounds.xMax&&anchor.y>=bounds.yMin&&anchor.y<=bounds.yMax;
  if (bounds) for (const [key,min,max] of [['x',bounds.xMin,bounds.xMax],['y',bounds.yMin,bounds.yMax]]) {
    if (axis && axis!==key) continue;
    const low=min+margin,high=max-margin;
    if (low>high) continue;
    if (visible) result[key]=Math.max(low,Math.min(high,result[key]));
    else result[key]+=Math.max(Math.min(low,start[key]),Math.min(Math.max(high,start[key]),pointer[key]))-pointer[key];
  }
  return {anchor:result,axis};
}

/** A magnet may correct the active coordinate, never the coordinate locked by Shift. */
export function axisAlignedSnap(anchor,candidate,axis) {
  if (!axis) return candidate;
  const locked=axis==='x'?'y':'x';
  if (Math.abs(candidate[locked]-anchor[locked])>1e-9) return null;
  return {...candidate,[locked]:anchor[locked]};
}
