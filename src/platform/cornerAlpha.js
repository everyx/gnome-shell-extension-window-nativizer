let giDeps = null;

async function loadGiDeps() {
    if (giDeps)
        return giDeps;
    try {
        const [{default: Gio}, {default: Shell}] = await Promise.all([
            import('gi://Gio'),
            import('gi://Shell'),
        ]);
        if (typeof Shell?.Screenshot?.composite_to_stream !== 'function')
            return null;
        giDeps = {Gio, Shell};
        return giDeps;
    } catch {
        return null;
    }
}

/** Alpha of a one-pixel composite; a pixbuf without alpha is opaque, not unknown. */
export function pixbufAlpha(pixbuf) {
    if (!pixbuf)
        return null;
    if (!pixbuf.get_has_alpha?.())
        return 255;
    const channels = pixbuf.get_n_channels();
    const pixels = pixbuf.get_pixels();
    return channels >= 4 && pixels.length >= 4 ? pixels[3] : null;
}

const CORNER_INSET = 1;
const DEEP_INSET = 3;

/** One composite per point: `scale` scales drawing, not the output, so a whole window is a full-size pixbuf. */
export async function readActorCornerAlpha(actor, frameRect, cancellable = null, insets = null) {
    if (!actor || typeof actor.paint_to_content !== 'function' ||
        !frameRect || frameRect.width < 32 || frameRect.height < 32)
        return null;

    // The map animation scales and fades around the centre, so its paint reads alpha 0 at the corners.
    if ((actor.opacity ?? 255) < 255 ||
        Math.abs((actor.scale_x ?? 1) - 1) > 1e-3 ||
        Math.abs((actor.scale_y ?? 1) - 1) > 1e-3)
        return null;

    const deps = await loadGiDeps();
    if (!deps || cancellable?.is_cancelled())
        return null;

    const texture = actor.paint_to_content(null)?.get_texture?.() ?? null;
    const texW = texture?.get_width?.() ?? 0;
    const texH = texture?.get_height?.() ?? 0;
    if (texW < 32 || texH < 32)
        return null;

    const geometry = cornerSamplePoints({
        frameWidth: frameRect.width,
        frameHeight: frameRect.height,
        texW,
        texH,
        insets,
    });
    if (!geometry)
        return null;
    const {points} = geometry;
    const alphas = await Promise.all(
        points.map(([px, py]) => readPixelAlpha(deps, texture, px, py)));
    if (cancellable?.is_cancelled())
        return null;
    if (alphas.some(alpha => alpha === null))
        return null;
    const sample = {corners: alphas.slice(0, 4), edges: alphas.slice(4, 8), interior: alphas[8]};
    if (alphas.length > 9)
        sample.edgesDeep = alphas.slice(9, 13);
    return sample;
}

export function cornerSamplePoints({frameWidth, frameHeight, texW, texH, insets} = {}) {
    if (!insets || !(frameWidth > 0) || !(frameHeight > 0) || !(texW > 0) || !(texH > 0))
        return null;
    const left = Math.max(0, insets.left ?? 0);
    const top = Math.max(0, insets.top ?? 0);
    const right = Math.max(0, insets.right ?? 0);
    const bottom = Math.max(0, insets.bottom ?? 0);
    const bufferW = frameWidth + left + right;
    const bufferH = frameHeight + top + bottom;
    if (bufferW <= 0 || bufferH <= 0)
        return null;
    const scaleX = texW / bufferW;
    const scaleY = texH / bufferH;
    const ox = Math.round(left * scaleX);
    const oy = Math.round(top * scaleY);
    const bodyW = Math.max(1, Math.round(frameWidth * scaleX));
    const bodyH = Math.max(1, Math.round(frameHeight * scaleY));
    const clampX = px => Math.min(texW - 1, Math.max(0, px));
    const clampY = py => Math.min(texH - 1, Math.max(0, py));
    const midX = ox + Math.floor(bodyW / 2);
    const midY = oy + Math.floor(bodyH / 2);
    const points = [
        [clampX(ox + CORNER_INSET), clampY(oy + CORNER_INSET)],
        [clampX(ox + bodyW - 1 - CORNER_INSET), clampY(oy + CORNER_INSET)],
        [clampX(ox + CORNER_INSET), clampY(oy + bodyH - 1 - CORNER_INSET)],
        [clampX(ox + bodyW - 1 - CORNER_INSET), clampY(oy + bodyH - 1 - CORNER_INSET)],
        [clampX(midX), clampY(oy + CORNER_INSET)],
        [clampX(ox + bodyW - 1 - CORNER_INSET), clampY(midY)],
        [clampX(midX), clampY(oy + bodyH - 1 - CORNER_INSET)],
        [clampX(ox + CORNER_INSET), clampY(midY)],
        [clampX(midX), clampY(midY)],
    ];
    if (bodyW >= 9 && bodyH >= 9) {
        points.push(
            [clampX(midX), clampY(oy + DEEP_INSET)],
            [clampX(ox + bodyW - 1 - DEEP_INSET), clampY(midY)],
            [clampX(midX), clampY(oy + bodyH - 1 - DEEP_INSET)],
            [clampX(ox + DEEP_INSET), clampY(midY)]
        );
    }
    return {points, scaleX, scaleY};
}

/** One point, one composite; the stream is the call's required sink, and unread. */
async function readPixelAlpha(deps, texture, x, y) {
    const {Gio, Shell} = deps;
    const stream = Gio.MemoryOutputStream.new_resizable();
    try {
        const pixbuf = await Shell.Screenshot.composite_to_stream(
            texture, x, y, 1, 1, 1, null, 0, 0, 1, stream);
        return pixbufAlpha(pixbuf);
    } catch {
        return null;
    } finally {
        try {
            if (!stream.is_closed())
                stream.close(null);
        } catch {
        }
    }
}
