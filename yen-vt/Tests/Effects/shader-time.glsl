void mainImage(out vec4 color, in vec2 at) {
    vec2 uv = at / iResolution.xy;
    uv.x += 0.04 * sin(uv.y * 12.0 + iTime * 3.0);
    uv.y += 0.5 * iTimeDelta;
    vec4 cell = texture(iChannel0, uv);
    float wave = 0.5 + 0.5 * cos(iTime * 2.0 + at.x * 0.2 + float(iFrame));
    color = vec4(mix(cell.rgb, vec3(wave, uv.y, iTime - floor(iTime)), 0.35) * cell.a, cell.a);
}
