float box(vec2 at, vec4 cursor) {
    vec2 far = max(vec2(cursor.x, cursor.y - cursor.w) - at, at - vec2(cursor.x + cursor.z, cursor.y));
    return max(far.x, far.y);
}

void mainImage(out vec4 color, in vec2 at) {
    color = texture(iChannel0, at / iResolution.xy);
    float moved = clamp((iTime - iTimeCursorChange) * 4.0, 0.0, 1.0);
    vec4 trail = mix(iPreviousCursor, iCurrentCursor, moved);
    vec4 tint = mix(iPreviousCursorColor, iCurrentCursorColor, moved);
    if (box(at, trail) < 0.0) color = mix(color, tint, 0.6);
    if (box(at, iCurrentCursor) < 0.0) color.rgb = iCurrentCursorColor.rgb * iCurrentCursorColor.a;
    if (at.y > 36.0) {
        float value = at.x < 16.0 ? float(iCurrentCursorStyle + 4 * iPreviousCursorStyle) / 16.0
            : at.x < 32.0 ? float(iFocus) : at.x < 48.0 ? iTimeFocus * 0.25 : float(iCursorVisible);
        color = vec4(value, iPalette[int(at.x) * 4].g, iCursorColor.b, 1.0);
    }
}
