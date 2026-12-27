import React, { memo, useId, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { colors } from '@/theme/tokens';
import { Serif } from './Typography';

// A static shoreline. The sun becomes a crescent during capture. Neither scene
// needs a frame loop, a microphone level subscription or a network image.
const fir = 'M0 0 L-3 10 -1 9 -6 17 -3 16 -8 23 -5 22 -10 30 -6 29 -11 37 -6 36 -13 45 -7 43 -15 52 -1 50 -1 59 1 59 1 50 14 53 7 44 12 46 6 36 11 38 5 28 9 30 4 21 7 23 3 15 5 17 2 9 3 11Z';
const trees = [[-2,60,1.68],[13,86,1.28],[27,50,1.86],[44,94,1.15],[59,77,1.55],[78,119,.9],[88,110,1.1],[101,136,.66],[116,131,.85],[132,148,.52],[141,153,.46],[367,110,.82],[381,83,1.28],[394,72,1.32]];
const ripples = Array.from({ length: 41 }, (_, i) => {
  const w = 3 + i * 17 % 38;
  const x = 302 - w / 2 + Math.sin(i * 46) * (4 + i * .74);
  return 'M' + x + ' ' + (125 + i * 1.7) + 'h' + w;
}).join(' ');

export const Dawn = memo(function Dawn({ night = false, height = 184 }: { night?: boolean; height?: number }) {
  // The illustration can occupy only part of a tablet or desktop window.
  const [width, setWidth] = useState(390);
  const scaleX = (height * 390) / (200 * width);
  const unique = useId().replace(/[^a-z0-9]/gi, '');
  const sky = 'sky' + unique;
  const water = 'water' + unique;
  const near = night ? '#122E30' : '#284F47';
  const middle = night ? '#204346' : '#658578';
  const surface = night ? colors.night : colors.paper;
  return (
    <View style={{ height }} onLayout={event => { if (event.nativeEvent.layout.width) setWidth(event.nativeEvent.layout.width); }}
      pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Svg width="100%" height="100%" viewBox="0 0 390 200" preserveAspectRatio="none" aria-hidden>
        <Defs>
          <LinearGradient id={sky} x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0" stopColor={surface} />
            <Stop offset=".53" stopColor={night ? '#294952' : '#FCE1BE'} />
            <Stop offset="1" stopColor={night ? '#547078' : '#FFBA86'} />
          </LinearGradient>
          <LinearGradient id={water} x1="0%" y1="0%" x2="0%" y2="100%">
            <Stop offset="0" stopColor={night ? '#5A7D82' : '#FFE0B9'} />
            <Stop offset="1" stopColor={night ? '#1E4045' : '#91AA99'} />
          </LinearGradient>
        </Defs>
        <Rect width="390" height="129" fill={'url(#' + sky + ')'} />
        <G transform={'translate(302 ' + (night ? 60 : 72) + ') scale(' + scaleX + ' 1)'}>
          {night ? <Path d="M-20 23 A31 31 0 1 0 6 -30 A26 26 0 0 1 -20 23Z" fill="#FDE4B6" />
            : <Circle r="31" fill="#FF9E62" />}
        </G>
        {night ? <Path d="M59 46h1M80 16h1M29 28h1M119 56h1M336 40h1M370 74h1M227 30h1M168 38h1" stroke="#FFE8C1" strokeWidth="2" strokeLinecap="round" />
          : <Path d="M204 67 Q235 63 253 66T296 67Q249 70 204 67M310 83 Q353 78 390 80V83Z M32 54 Q67 45 110 54Z" fill="#FFF7DE" opacity=".8" />}
        <Path d="M0 63 Q51 60 99 82 L130 88 Q177 62 196 71 L246 90 Q263 92 286 100 Q345 81 390 46 V133H0Z" fill={night ? '#46626B' : '#E6AA80'} />
        <Path d="M0 66 Q45 62 93 89 Q132 91 160 108 Q198 100 220 91 Q232 86 246 92 Q265 101 283 105 Q341 97 390 64 V132H0Z" fill={night ? '#37575F' : '#C6A88A'} />
        <Path d="M0 96 Q45 80 82 92 C111 104 116 99 148 107 Q175 114 219 108 Q250 105 288 118 Q327 103 350 102 L390 84 V128H0Z" fill={night ? '#2B4A50' : '#96A28C'} />
        <Rect y="123" width="390" height="77" fill={'url(#' + water + ')'} />
        <Path d={ripples} stroke={night ? '#DFDEBF' : '#FFF3CA'} strokeOpacity=".86" strokeWidth="1.3" strokeLinecap="round" />
        <Path d="M0 91 Q35 95 64 106 C100 114 127 113 157 120 Q206 128 251 130 Q225 137 82 136 L0 144Z M390 101 Q359 104 341 117 L310 126 Q347 130 390 128Z" fill={middle} />
        <Path d="M99 143h66m14-4h39m125 0h38m-159 21h60m-16-10h-29m-13 20h18m30 8h26" stroke={middle} opacity=".48" />
        <Path d="M0 113 Q39 107 81 131 C100 139 112 134 129 143 Q142 149 190 155 Q145 160 98 157 L0 151Z M390 113 Q359 118 334 135 L390 136Z" fill={night ? '#1A383F' : '#486F65'} />
        <G fill={near}>
          {trees.map(([x,y,s]) => <Path key={x} d={fir} transform={'translate(' + x + ' ' + y + ') scale(' + s + ')'} />)}
          <Path d="M0 133 Q32 141 53 149 Q85 152 106 166 Q139 170 165 184 L197 200H0Z M390 135 Q373 139 370 142 Q349 147 339 162 L311 167 Q285 170 277 178 L244 188 L208 200H390Z" />
        </G>
        <Path d="M-5 149 Q55 168 106 180 Q139 184 162 202H0Z M390 151 L376 157 L361 170 L334 175 Q301 179 264 202 H390Z" fill={night ? colors.night : '#193E39'} />
        {!night && <Path d="M158 35q6 0 9 5q2-6 9-8m17 16q5 0 7 4q2-5 8-6m-85 8q4-1 7 2q1-4 6-5" stroke="#704B36" fill="none" strokeWidth="1.5" strokeLinecap="round" />}
      </Svg>
    </View>
  );
});

export function Mark({ color = colors.terracotta, size = 28 }: { color?: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 32 32" aria-hidden>
      {[10, 21, 28, 17, 25, 12].map((h, i) =>
        <Rect key={i} x={1.5 + i * 5.1} y={(32 - h) / 2} width={3.6} height={h} rx={1.8} fill={color} />)}
    </Svg>
  );
}

export function Wordmark({ dark = false }: { dark?: boolean }) {
  return (
    <View style={styles.wordmark}>
      <Mark color={dark ? colors.sun : colors.terracotta} />
      <Serif style={[styles.name, dark && { color: colors.paper }]}>Mirra</Serif>
    </View>
  );
}

const styles = StyleSheet.create({
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  name: { fontSize: 34, lineHeight: 42, letterSpacing: -1 },
});
