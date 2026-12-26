// NIVEL 3 – încarci una sau mai multe partituri generate de aplicație (PNG/JPEG/PDF – exportate,
// tipărite și scanate sau fotografiate; pe calculator și prin drag and drop); aplicația le
// citește banda de culori și portativul (scanDecode.ts), reconstruiește melodia și reface tabloul, pe care îl poți salva
// (PNG/JPEG/TIFF) și, opțional, asculta. Tabloul are două stiluri, la alegere: floarea-soarelui
// (toate notele ca puncte de culoare) sau spirala de aur. Toggle-ul schimbă și previzualizarea.
// Click pe tabloul general redă toată melodia; click pe una din miniaturile de sub el (câte una
// pe fiecare partitură încărcată) redă doar notele acelei partituri.

import React, { useCallback, useMemo, useRef, useState } from 'react';
import { View, Text, Pressable, StyleSheet, ActivityIndicator, ScrollView, LayoutChangeEvent } from 'react-native';
import { Canvas, Circle, Path, Skia } from '@shopify/react-native-skia';
import { SaveSheet, type ExportedFile } from '../components/SaveSheet';
import { decodeScoresDetailed, lastDecodeInfo, type ScorePixels } from '../core/scoreDecode';
import { melodyToEvents, melodyBeats, type MelodyNote } from '../core/imageMelody';
import { sunflowerDots, DOT_OPACITY } from '../core/tablou';
import { buildScene } from '../core/scene';
import { rgbToCss } from '../core/golden';
import { renderLevel2Mix } from '../core/level2Mix';
import { exportTablouImage, TABLOU_STYLES, type ImageKind, type TablouStyle } from '../render/exportImage';
import { exportMixFile, type AudioKind } from '../io/exportComposition';
import { stampName, writeBase64 } from '../io/files';
import { pickScoreImages, scoresFromFiles, type ImageSource } from '../io/imageSource';
import { DropZone } from '../components/DropZone';
import type { AudioEngine } from '../audio/AudioEngine';

const KINDS = [{ id: 'png', label: 'PNG' }, { id: 'jpeg', label: 'JPEG' }, { id: 'tiff', label: 'TIFF' }];
const PLAY_BPM = 105;
const THUMB_W = 92;
const THUMB_H = Math.round(THUMB_W * (1754 / 1240));   // proporția A4 verticală (ca partitura)

// „all” = tabloul general (toată melodia); un număr = indicele paginii (0-based).
type PlayTarget = 'all' | number | null;

interface Props {
  engine: React.RefObject<AudioEngine | null>;
  injected?: ScorePixels[] | null;
}

export function Level3({ engine, injected }: Props) {
  const [melody, setMelody] = useState<MelodyNote[]>([]);
  const [pageMelodies, setPageMelodies] = useState<MelodyNote[][]>([]);
  const [pageCount, setPageCount] = useState(0);
  const [grayPages, setGrayPages] = useState(0);
  const [loading, setLoading] = useState(false);
  const [playTarget, setPlayTarget] = useState<PlayTarget>(null);
  const [error, setError] = useState<string | null>(null);
  const [saveOpen, setSaveOpen] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [style, setStyle] = useState<TablouStyle>('floare');
  const stopper = useRef<(() => void) | null>(null);

  const decode = useCallback((pages: ScorePixels[]) => {
    setError(null);
    try {
      const { melody: m, pages: pm } = decodeScoresDetailed(pages);
      setMelody(m);
      setPageMelodies(pm);
      setPageCount(pages.length);
      setGrayPages(lastDecodeInfo.gray);
      (globalThis as any).__mcMelody = m.map(n => [n.col, n.row, n.beats]);   // pentru autotestul desktop
      (globalThis as any).__mcDecodeDebug = lastDecodeInfo.debug;
    } catch (e: any) {
      setMelody([]);
      setPageMelodies([]);
      setError(e?.message ?? String(e));
    }
  }, []);

  React.useEffect(() => { if (injected?.length) decode(injected); }, [injected, decode]);

  // aceeași cale pentru butonul „Alege partituri” și pentru drag and drop (imagini sau PDF)
  const load = useCallback(async (get: () => Promise<ImageSource[]>) => {
    setLoading(true);
    setError(null);
    try {
      const imgs = await get();
      await new Promise(r => setTimeout(r, 0));   // lasă indicatorul să apară înainte de citire
      if (imgs.length) decode(imgs.map((s: ImageSource) => ({ rgba: s.rgba, width: s.width, height: s.height, name: s.name })));
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setLoading(false);
    }
  }, [decode]);
  const choose = useCallback(() => load(pickScoreImages), [load]);
  const onDropFiles = useCallback((files: any[]) => load(() => scoresFromFiles(files)), [load]);

  const events = useMemo(() => melodyToEvents(melody, PLAY_BPM, 'pian', 0), [melody]);

  // previzualizarea tabloului = exact imaginea care se salvează (același stil ales)
  const dots = useMemo(() => {
    if (style !== 'floare' || !box.w || !melody.length) return null;
    return sunflowerDots(melody.length, box.w, box.h).map((d, i) => ({ ...d, color: melody[i].color }));
  }, [style, box, melody]);

  const scene = useMemo(() => {
    if (style !== 'spirala' || !box.w || !events.length) return null;
    return buildScene({ width: box.w, height: box.h, events, nowMs: 1e12, insertPhase: 1, pxPerSec: 60, fill: 0.98, cover: true });
  }, [style, box, events]);

  // miniatura fiecărei partituri: același stil (floare/spirală), la o mărime fixă mică
  const pageViews = useMemo(() => pageMelodies.map(pm => {
    const dots = style === 'floare' && pm.length
      ? sunflowerDots(pm.length, THUMB_W, THUMB_H).map((d, i) => ({ ...d, color: pm[i].color }))
      : null;
    let scene: ReturnType<typeof buildScene> | null = null;
    if (style === 'spirala' && pm.length) {
      const ev = melodyToEvents(pm, PLAY_BPM, 'pian', 0);
      scene = buildScene({ width: THUMB_W, height: THUMB_H, events: ev, nowMs: 1e12, insertPhase: 1, pxPerSec: 60, fill: 0.98, cover: true });
    }
    return { dots, scene };
  }), [pageMelodies, style]);

  const poly = (pts: { x: number; y: number }[]) => {
    const p = Skia.Path.Make();
    pts.forEach((pt, i) => (i ? p.lineTo(pt.x, pt.y) : p.moveTo(pt.x, pt.y)));
    return p;
  };

  const stop = useCallback(() => { stopper.current?.(); stopper.current = null; setPlayTarget(null); }, []);

  // redă un mix (melodia completă sau doar o pagină) și oprește singur la final
  const playMix = useCallback(async (m: MelodyNote[], target: PlayTarget) => {
    const eng = engine.current;
    if (!eng || !m.length) return;
    stopper.current?.();
    await eng.ensureRunning();
    const sr = eng.sampleRate;
    const mix = renderLevel2Mix(m, PLAY_BPM, 'pian', null, sr, eng.getSampleSets());
    stopper.current = eng.playPCM(mix, sr);
    setPlayTarget(target);
    setTimeout(() => {
      setPlayTarget(cur => (cur === target ? null : cur));
      if (stopper.current) stopper.current = null;
    }, (mix.length / sr) * 1000 + 200);
  }, [engine]);

  // click pe tabloul general: toată melodia, de la început la sfârșit
  const play = useCallback(() => {
    if (playTarget === 'all') { stop(); return; }
    playMix(melody, 'all');
  }, [melody, playTarget, playMix, stop]);

  // click pe o miniatură: doar notele partiturii corespunzătoare
  const playPage = useCallback((i: number) => {
    if (playTarget === i) { stop(); return; }
    playMix(pageMelodies[i] ?? [], i);
  }, [pageMelodies, playTarget, playMix, stop]);

  const exportImage = async (kind: string, st: string): Promise<ExportedFile[]> => {
    const b64 = exportTablouImage(events, kind as ImageKind, st as TablouStyle);
    return [{ uri: await writeBase64(stampName(kind, '_tablou'), b64), ext: kind }];
  };
  const exportAudio = (kind: AudioKind, onProgress?: (p: number) => void) =>
    exportMixFile(renderLevel2Mix(melody, PLAY_BPM, 'pian', null, 44100, engine.current?.getSampleSets()), kind, onProgress);

  const onLayout = (e: LayoutChangeEvent) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height });
  const beats = melodyBeats(melody);

  return (
    <DropZone onFiles={onDropFiles} label="Eliberează aici partiturile (JPEG, PNG sau PDF)">
      <View style={styles.top} onLayout={onLayout}>
        {melody.length ? (
          <Pressable style={StyleSheet.absoluteFill} onPress={play}>
            <Canvas style={StyleSheet.absoluteFill}>
              {scene && scene.arcs.map((a, i) => (
                <Path key={`h${i}`} path={poly(a.points)} style="stroke" strokeCap="round"
                  strokeWidth={a.strokeWidth * 1.35} color={`rgba(255,255,255,${0.18 * a.alpha})`} />
              ))}
              {scene && scene.arcs.map((a, i) => (
                <Path key={`a${i}`} path={poly(a.points)} style="stroke" strokeCap="round"
                  strokeWidth={a.strokeWidth} color={rgbToCss(a.color, a.alpha)} />
              ))}
              {scene && scene.nodes.map((n, i) => (
                <Circle key={`c${i}`} cx={n.x} cy={n.y} r={n.radius} color={rgbToCss(n.color, n.alpha)} />
              ))}
              {dots && dots.map((d, i) => (
                <Circle key={i} cx={d.x} cy={d.y} r={d.r} color={rgbToCss(d.color, DOT_OPACITY)} />
              ))}
            </Canvas>
            {playTarget === 'all' && <View style={styles.playingRing} pointerEvents="none" />}
          </Pressable>
        ) : (
          <Pressable style={styles.empty} onPress={choose}>
            {loading ? <ActivityIndicator color="#ffd700" /> : (
              <>
                <Text style={styles.emptyIcon}>＋</Text>
                <Text style={styles.emptyTxt}>Încarcă sau trage aici una sau mai multe partituri</Text>
                <Text style={styles.emptySub}>Partituri Music&Color (Nivelul 2) ca JPEG, PNG sau PDF – exportate, tipărite și scanate sau fotografiate. Din banda de culori și de pe portativ se reface tabloul.</Text>
              </>
            )}
          </Pressable>
        )}
      </View>
      {pageMelodies.length > 1 && (
        <View style={styles.thumbRow}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.thumbScroll}>
            {pageMelodies.map((pm, i) => {
              const view = pageViews[i];
              return (
                <Pressable key={i} onPress={() => playPage(i)} disabled={!pm.length}
                  style={[styles.thumb, playTarget === i && styles.thumbOn, !pm.length && styles.off]}>
                  <Canvas style={{ width: THUMB_W, height: THUMB_H }}>
                    {view?.scene?.arcs.map((a, k) => (
                      <Path key={`h${k}`} path={poly(a.points)} style="stroke" strokeCap="round"
                        strokeWidth={a.strokeWidth * 1.35} color={`rgba(255,255,255,${0.18 * a.alpha})`} />
                    ))}
                    {view?.scene?.arcs.map((a, k) => (
                      <Path key={`a${k}`} path={poly(a.points)} style="stroke" strokeCap="round"
                        strokeWidth={a.strokeWidth} color={rgbToCss(a.color, a.alpha)} />
                    ))}
                    {view?.scene?.nodes.map((n, k) => (
                      <Circle key={`c${k}`} cx={n.x} cy={n.y} r={n.radius} color={rgbToCss(n.color, n.alpha)} />
                    ))}
                    {view?.dots?.map((d, k) => (
                      <Circle key={k} cx={d.x} cy={d.y} r={d.r} color={rgbToCss(d.color, DOT_OPACITY)} />
                    ))}
                  </Canvas>
                  <Text style={[styles.thumbLabel, playTarget === i && styles.thumbLabelOn]}>{i + 1}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </View>
      )}
      <View style={styles.divider} />
      <View style={styles.panel}>
        {melody.length > 0 && (
          <View style={styles.styleRow}>
            {TABLOU_STYLES.map(s => (
              <Pressable key={s.id} onPress={() => setStyle(s.id)}
                style={[styles.styleChip, style === s.id && styles.styleChipOn]}>
                <Text style={[styles.styleTxt, style === s.id && styles.styleTxtOn]}>{s.label}</Text>
              </Pressable>
            ))}
          </View>
        )}
        <View style={styles.row}>
          <Btn label={melody.length ? 'Alte partituri' : 'Alege partituri'} onPress={choose} disabled={loading} />
          <Btn label={playTarget === 'all' ? '■ Oprește' : '▶ Ascultă'} onPress={play} disabled={!melody.length} />
          <Btn label="Salvează tabloul" onPress={() => { stop(); setSaveOpen(true); }} disabled={!melody.length} main />
        </View>
        <Text style={styles.info}>
          {loading ? 'Se citesc partiturile…' : melody.length
            ? `${pageCount} ${pageCount === 1 ? 'pagină' : 'pagini'} → ${melody.length} note (${beats} pătrimi) reconstruite`
              + (grayPages ? ` · ${grayPages === pageCount ? 'scanare alb-negru' : `${grayPages} pagini alb-negru`}: notele citite de pe portativ, nuanțele aproximate după luminozitate` : '')
            : 'Alege sau trage aici partituri (JPEG, PNG, PDF) pentru a reface tabloul.'}
        </Text>
        {error && <Text style={styles.error}>{error}</Text>}
      </View>

      <SaveSheet
        visible={saveOpen}
        title="Salvează tabloul"
        subtitle={`${melody.length} note · din ${pageCount} ${pageCount === 1 ? 'pagină' : 'pagini'}`}
        imageLabel="Tabloul"
        imageKinds={KINDS}
        imageStyles={TABLOU_STYLES}
        imageStyle={style}
        onImageStyleChange={(id) => setStyle(id as TablouStyle)}
        exportImage={exportImage}
        exportAudio={exportAudio}
        onClose={() => setSaveOpen(false)}
      />
    </DropZone>
  );
}

function Btn({ label, onPress, disabled, main }: { label: string; onPress: () => void; disabled?: boolean; main?: boolean }) {
  return (
    <Pressable onPress={onPress} disabled={disabled} style={[styles.btn, main && styles.btnMain, disabled && styles.off]}>
      <Text numberOfLines={1} adjustsFontSizeToFit style={[styles.btnTxt, main && styles.btnMainTxt]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  top: { flex: 3, backgroundColor: '#0e0e12' },
  playingRing: {
    ...StyleSheet.absoluteFillObject, borderWidth: 2, borderColor: '#ffd700', borderRadius: 4,
  },
  thumbRow: { backgroundColor: '#0e0e12', paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth, borderColor: '#333' },
  thumbScroll: { paddingHorizontal: 10, gap: 8 },
  thumb: {
    width: THUMB_W, alignItems: 'center', gap: 3, borderRadius: 6, borderWidth: 1.5, borderColor: 'transparent', padding: 2,
  },
  thumbOn: { borderColor: '#ffd700' },
  thumbLabel: { color: '#8a8a99', fontSize: 11, fontWeight: '700' },
  thumbLabelOn: { color: '#ffd700' },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: '#333' },
  panel: { backgroundColor: '#181822', padding: 12, gap: 8 },
  row: { flexDirection: 'row', gap: 8 },
  styleRow: { flexDirection: 'row', gap: 8 },
  styleChip: { flex: 1, paddingVertical: 7, borderRadius: 14, borderWidth: 1, borderColor: '#44445a', alignItems: 'center' },
  styleChipOn: { backgroundColor: '#ffd700', borderColor: '#ffd700' },
  styleTxt: { color: '#c9c9d6', fontSize: 12, fontWeight: '700' },
  styleTxtOn: { color: '#111' },
  info: { color: '#c9c9d6', fontSize: 12 },
  error: { color: '#ff7a6b', fontSize: 12 },
  btn: { flex: 1, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: '#ffd700', alignItems: 'center', paddingHorizontal: 4 },
  btnMain: { backgroundColor: '#ffd700' },
  btnTxt: { color: '#ffd700', fontSize: 13, fontWeight: '700' },
  btnMainTxt: { color: '#111' },
  off: { opacity: 0.35 },
  empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 8 },
  emptyIcon: { color: '#ffd700', fontSize: 40, fontWeight: '300' },
  emptyTxt: { color: '#e6e6ee', fontSize: 15, fontWeight: '700' },
  emptySub: { color: '#8a8a99', fontSize: 12, textAlign: 'center' },
});
