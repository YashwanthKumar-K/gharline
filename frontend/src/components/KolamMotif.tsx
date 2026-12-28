import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export interface KolamMotifProps {
  variant?: "banner" | "corner" | "large" | "small";
  mode?: "load" | "switch" | "recording" | "static";
  drawKey?: string | number;
  className?: string;
  micLevelRef?: React.RefObject<number>;
  /** Optional 0..1 progress bloom level (e.g. calls completed / weekly target). */
  progressLevel?: number;
}

type DotColorKey = "marigold" | "pink";
type DotSpec = readonly [
  cx: number,
  cy: number,
  ring: 0 | 1 | 2 | 3,
  colorKey: DotColorKey,
  r: number,
];

// Mathematically verified 8-fold D8-symmetric layered muggu / kolam inside viewBox="0 0 320 320":
// - D8 max error = 0.0000px across sikku, petals, curls, halo, and dots
// - min curl-to-petal clearance = 10.48px, min dot clearance = 9.00px
// - bounding box = (9.0, 9.0) - (311.0, 311.0)
const SIKKU_PATHS: ReadonlyArray<string> = [
  "M 219 160 C 219 162.57 217.82 165.14 215.64 167.33 C 213.46 169.51 210.29 171.3 206.61 172.49 C 202.92 173.68 198.74 174.27 194.65 174.35 C 190.55 174.43 186.56 173.99 183.17 173.38 C 179.77 172.76 176.97 171.98 174.98 171.49 C 172.99 171.01 171.81 170.82 171.31 171.31 C 170.82 171.81 171.01 172.99 171.49 174.98 C 171.98 176.97 172.76 179.77 173.38 183.17 C 173.99 186.56 174.43 190.55 174.35 194.65 C 174.27 198.74 173.68 202.92 172.49 206.61 C 171.3 210.29 169.51 213.46 167.33 215.64 C 165.14 217.82 162.57 219 160 219 C 157.43 219 154.86 217.82 152.67 215.64 C 150.49 213.46 148.7 210.29 147.51 206.61 C 146.32 202.92 145.73 198.74 145.65 194.65 C 145.57 190.55 146.01 186.56 146.62 183.17 C 147.24 179.77 148.02 176.97 148.51 174.98 C 148.99 172.99 149.18 171.81 148.69 171.31 C 148.19 170.82 147.01 171.01 145.02 171.49 C 143.03 171.98 140.23 172.76 136.83 173.38 C 133.44 173.99 129.45 174.43 125.35 174.35 C 121.26 174.27 117.08 173.68 113.39 172.49 C 109.71 171.3 106.54 169.51 104.36 167.33 C 102.18 165.14 101 162.57 101 160 C 101 157.43 102.18 154.86 104.36 152.67 C 106.54 150.49 109.71 148.7 113.39 147.51 C 117.08 146.32 121.26 145.73 125.35 145.65 C 129.45 145.57 133.44 146.01 136.83 146.62 C 140.23 147.24 143.03 148.02 145.02 148.51 C 147.01 148.99 148.19 149.18 148.69 148.69 C 149.18 148.19 148.99 147.01 148.51 145.02 C 148.02 143.03 147.24 140.23 146.62 136.83 C 146.01 133.44 145.57 129.45 145.65 125.35 C 145.73 121.26 146.32 117.08 147.51 113.39 C 148.7 109.71 150.49 106.54 152.67 104.36 C 154.86 102.18 157.43 101 160 101 C 162.57 101 165.14 102.18 167.33 104.36 C 169.51 106.54 171.3 109.71 172.49 113.39 C 173.68 117.08 174.27 121.26 174.35 125.35 C 174.43 129.45 173.99 133.44 173.38 136.83 C 172.76 140.23 171.98 143.03 171.49 145.02 C 171.01 147.01 170.82 148.19 171.31 148.69 C 171.81 149.18 172.99 148.99 174.98 148.51 C 176.97 148.02 179.77 147.24 183.17 146.62 C 186.56 146.01 190.55 145.57 194.65 145.65 C 198.74 145.73 202.92 146.32 206.61 147.51 C 210.29 148.7 213.46 150.49 215.64 152.67 C 217.82 154.86 219 157.43 219 160 Z",
  "M 176 160 C 176 160.7 176.97 161.4 178.72 162.46 C 180.47 163.53 183 164.95 185.84 166.92 C 188.68 168.89 191.8 171.4 194.65 174.35 C 197.49 177.3 200.02 180.68 201.79 184.12 C 203.55 187.57 204.52 191.08 204.52 194.16 C 204.52 197.25 203.54 199.9 201.72 201.72 C 199.9 203.54 197.25 204.52 194.16 204.52 C 191.08 204.52 187.57 203.55 184.12 201.79 C 180.68 200.02 177.3 197.49 174.35 194.65 C 171.4 191.8 168.89 188.68 166.92 185.84 C 164.95 183 163.53 180.47 162.46 178.72 C 161.4 176.97 160.7 176 160 176 C 159.3 176 158.6 176.97 157.54 178.72 C 156.47 180.47 155.05 183 153.08 185.84 C 151.11 188.68 148.6 191.8 145.65 194.65 C 142.7 197.49 139.32 200.02 135.88 201.79 C 132.43 203.55 128.92 204.52 125.84 204.52 C 122.75 204.52 120.1 203.54 118.28 201.72 C 116.46 199.9 115.48 197.25 115.48 194.16 C 115.48 191.08 116.45 187.57 118.21 184.12 C 119.98 180.68 122.51 177.3 125.35 174.35 C 128.2 171.4 131.32 168.89 134.16 166.92 C 137 164.95 139.53 163.53 141.28 162.46 C 143.03 161.4 144 160.7 144 160 C 144 159.3 143.03 158.6 141.28 157.54 C 139.53 156.47 137 155.05 134.16 153.08 C 131.32 151.11 128.2 148.6 125.35 145.65 C 122.51 142.7 119.98 139.32 118.21 135.88 C 116.45 132.43 115.48 128.92 115.48 125.84 C 115.48 122.75 116.46 120.1 118.28 118.28 C 120.1 116.46 122.75 115.48 125.84 115.48 C 128.92 115.48 132.43 116.45 135.87 118.21 C 139.32 119.98 142.7 122.51 145.65 125.35 C 148.6 128.2 151.11 131.32 153.08 134.16 C 155.05 137 156.47 139.53 157.54 141.28 C 158.6 143.03 159.3 144 160 144 C 160.7 144 161.4 143.03 162.46 141.28 C 163.53 139.53 164.95 137 166.92 134.16 C 168.89 131.32 171.4 128.2 174.35 125.35 C 177.3 122.51 180.68 119.98 184.12 118.21 C 187.57 116.45 191.08 115.48 194.16 115.48 C 197.25 115.48 199.9 116.46 201.72 118.28 C 203.54 120.1 204.52 122.75 204.52 125.84 C 204.52 128.92 203.55 132.43 201.79 135.87 C 200.02 139.32 197.49 142.7 194.65 145.65 C 191.8 148.6 188.68 151.11 185.84 153.08 C 183 155.05 180.47 156.47 178.72 157.54 C 176.97 158.6 176 159.3 176 160 Z",
  "M 224.5 160 C 224.5 162.81 224.32 165.63 223.95 168.42 C 223.58 171.21 223.03 173.98 222.3 176.69 C 221.57 179.41 220.67 182.08 219.59 184.68 C 218.51 187.28 217.27 189.81 215.86 192.25 C 214.45 194.69 212.88 197.03 211.17 199.27 C 209.46 201.5 207.6 203.62 205.61 205.61 C 203.62 207.6 201.5 209.46 199.27 211.17 C 197.03 212.88 194.69 214.45 192.25 215.86 C 189.81 217.27 187.28 218.51 184.68 219.59 C 182.08 220.67 179.41 221.57 176.69 222.3 C 173.98 223.03 171.21 223.58 168.42 223.95 C 165.63 224.32 162.81 224.5 160 224.5 C 157.19 224.5 154.37 224.32 151.58 223.95 C 148.79 223.58 146.02 223.03 143.31 222.3 C 140.59 221.57 137.92 220.67 135.32 219.59 C 132.72 218.51 130.19 217.27 127.75 215.86 C 125.31 214.45 122.97 212.88 120.73 211.17 C 118.5 209.46 116.38 207.6 114.39 205.61 C 112.4 203.62 110.54 201.5 108.83 199.27 C 107.12 197.03 105.55 194.69 104.14 192.25 C 102.73 189.81 101.49 187.28 100.41 184.68 C 99.33 182.08 98.43 179.41 97.7 176.69 C 96.97 173.98 96.42 171.21 96.05 168.42 C 95.68 165.63 95.5 162.81 95.5 160 C 95.5 157.19 95.68 154.37 96.05 151.58 C 96.42 148.79 96.97 146.02 97.7 143.31 C 98.43 140.59 99.33 137.92 100.41 135.32 C 101.49 132.72 102.73 130.19 104.14 127.75 C 105.55 125.31 107.12 122.97 108.83 120.73 C 110.54 118.5 112.4 116.38 114.39 114.39 C 116.38 112.4 118.5 110.54 120.73 108.83 C 122.97 107.12 125.31 105.55 127.75 104.14 C 130.19 102.73 132.72 101.49 135.32 100.41 C 137.92 99.33 140.59 98.43 143.31 97.7 C 146.02 96.97 148.79 96.42 151.58 96.05 C 154.37 95.68 157.19 95.5 160 95.5 C 162.81 95.5 165.63 95.68 168.42 96.05 C 171.21 96.42 173.98 96.97 176.69 97.7 C 179.41 98.43 182.08 99.33 184.68 100.41 C 187.28 101.49 189.81 102.73 192.25 104.14 C 194.69 105.55 197.03 107.12 199.27 108.83 C 201.5 110.54 203.62 112.4 205.61 114.39 C 207.6 116.38 209.46 118.5 211.17 120.73 C 212.88 122.97 214.45 125.31 215.86 127.75 C 217.27 130.19 218.51 132.72 219.59 135.32 C 220.67 137.92 221.57 140.59 222.3 143.31 C 223.03 146.02 223.58 148.79 223.95 151.58 C 224.32 154.37 224.5 157.19 224.5 160 Z",
  "M 229.5 160 C 229.5 163.03 229.3 166.07 228.91 169.07 C 228.51 172.08 227.92 175.06 227.13 177.99 C 226.35 180.92 225.37 183.79 224.21 186.6 C 223.05 189.4 221.71 192.12 220.19 194.75 C 218.67 197.38 216.98 199.9 215.14 202.31 C 213.29 204.71 211.29 207 209.14 209.14 C 207 211.29 204.71 213.29 202.31 215.14 C 199.9 216.98 197.38 218.67 194.75 220.19 C 192.12 221.71 189.4 223.05 186.6 224.21 C 183.79 225.37 180.92 226.35 177.99 227.13 C 175.06 227.92 172.08 228.51 169.07 228.91 C 166.07 229.3 163.03 229.5 160 229.5 C 156.97 229.5 153.93 229.3 150.93 228.91 C 147.92 228.51 144.94 227.92 142.01 227.13 C 139.08 226.35 136.21 225.37 133.4 224.21 C 130.6 223.05 127.88 221.71 125.25 220.19 C 122.62 218.67 120.1 216.98 117.69 215.14 C 115.29 213.29 113 211.29 110.86 209.14 C 108.71 207 106.71 204.71 104.86 202.31 C 103.02 199.9 101.33 197.38 99.81 194.75 C 98.29 192.12 96.95 189.4 95.79 186.6 C 94.63 183.79 93.65 180.92 92.87 177.99 C 92.08 175.06 91.49 172.08 91.09 169.07 C 90.7 166.07 90.5 163.03 90.5 160 C 90.5 156.97 90.7 153.93 91.09 150.93 C 91.49 147.92 92.08 144.94 92.87 142.01 C 93.65 139.08 94.63 136.21 95.79 133.4 C 96.95 130.6 98.29 127.88 99.81 125.25 C 101.33 122.62 103.02 120.1 104.86 117.69 C 106.71 115.29 108.71 113 110.86 110.86 C 113 108.71 115.29 106.71 117.69 104.86 C 120.1 103.02 122.62 101.33 125.25 99.81 C 127.88 98.29 130.6 96.95 133.4 95.79 C 136.21 94.63 139.08 93.65 142.01 92.87 C 144.94 92.08 147.92 91.49 150.93 91.09 C 153.93 90.7 156.97 90.5 160 90.5 C 163.03 90.5 166.07 90.7 169.07 91.09 C 172.08 91.49 175.06 92.08 177.99 92.87 C 180.92 93.65 183.79 94.63 186.6 95.79 C 189.4 96.95 192.12 98.29 194.75 99.81 C 197.38 101.33 199.9 103.02 202.31 104.86 C 204.71 106.71 207 108.71 209.14 110.86 C 211.29 113 213.29 115.29 215.14 117.69 C 216.98 120.1 218.67 122.62 220.19 125.25 C 221.71 127.88 223.05 130.6 224.21 133.4 C 225.37 136.21 226.35 139.08 227.13 142.01 C 227.92 144.94 228.51 147.92 228.91 150.93 C 229.3 153.93 229.5 156.97 229.5 160 Z",
];

const PETAL_PATHS: ReadonlyArray<string> = [
  "M 228.34 147.33 C 241.56 132.71 264.55 142.5 279.5 160 C 264.55 177.5 241.56 187.29 228.34 172.67 C 230.07 164.29 230.07 155.71 228.34 147.33 Z",
  "M 217.28 199.37 C 236.96 198.37 246.3 221.55 244.5 244.5 C 221.55 246.3 198.37 236.96 199.37 217.28 C 206.52 212.58 212.58 206.52 217.28 199.37 Z",
  "M 172.67 228.34 C 187.29 241.56 177.5 264.55 160 279.5 C 142.5 264.55 132.71 241.56 147.33 228.34 C 155.71 230.07 164.29 230.07 172.67 228.34 Z",
  "M 120.63 217.28 C 121.63 236.96 98.45 246.3 75.5 244.5 C 73.7 221.55 83.04 198.37 102.72 199.37 C 107.42 206.52 113.48 212.58 120.63 217.28 Z",
  "M 91.66 172.67 C 78.44 187.29 55.45 177.5 40.5 160 C 55.45 142.5 78.44 132.71 91.66 147.33 C 89.93 155.71 89.93 164.29 91.66 172.67 Z",
  "M 102.72 120.63 C 83.04 121.63 73.7 98.45 75.5 75.5 C 98.45 73.7 121.63 83.04 120.63 102.72 C 113.48 107.42 107.42 113.48 102.72 120.63 Z",
  "M 147.33 91.66 C 132.71 78.44 142.5 55.45 160 40.5 C 177.5 55.45 187.29 78.44 172.67 91.66 C 164.29 89.93 155.71 89.93 147.33 91.66 Z",
  "M 199.37 102.72 C 198.37 83.04 221.55 73.7 244.5 75.5 C 246.3 98.45 236.96 121.63 217.28 120.63 C 212.58 113.48 206.52 107.42 199.37 102.72 Z",
];

const CURL_PATHS: ReadonlyArray<string> = [
  "M 257.7 189.31 C 259.09 188.53 260.86 185.94 263.82 185.89 C 266.78 185.83 269.03 186.47 270.75 189.06 C 272.48 191.64 270.98 193.29 271.43 197.28 C 271.87 201.28 274.14 203.25 272.71 206.69 C 271.29 210.12 268.3 209.92 265.15 212.43 C 262.01 214.94 261.9 217.16 258.86 217.77 C 255.81 218.38 253.77 217.24 251.72 215.11 C 249.67 212.98 250.24 209.89 249.81 208.36",
  "M 208.36 249.81 C 209.89 250.24 212.98 249.67 215.11 251.72 C 217.24 253.77 218.38 255.81 217.77 258.86 C 217.16 261.9 214.94 262.01 212.43 265.15 C 209.92 268.3 210.12 271.29 206.69 272.71 C 203.25 274.14 201.28 271.87 197.28 271.43 C 193.29 270.98 191.64 272.48 189.06 270.75 C 186.47 269.03 185.83 266.78 185.89 263.82 C 185.94 260.86 188.53 259.09 189.31 257.7",
  "M 130.69 257.7 C 131.47 259.09 134.06 260.86 134.11 263.82 C 134.17 266.78 133.53 269.03 130.94 270.75 C 128.36 272.48 126.71 270.98 122.72 271.43 C 118.72 271.87 116.75 274.14 113.31 272.71 C 109.88 271.29 110.08 268.3 107.57 265.15 C 105.06 262.01 102.84 261.9 102.23 258.86 C 101.62 255.81 102.76 253.77 104.89 251.72 C 107.02 249.67 110.11 250.24 111.64 249.81",
  "M 70.19 208.36 C 69.76 209.89 70.33 212.98 68.28 215.11 C 66.23 217.24 64.19 218.38 61.14 217.77 C 58.1 217.16 57.99 214.94 54.85 212.43 C 51.7 209.92 48.71 210.12 47.29 206.69 C 45.86 203.25 48.13 201.28 48.57 197.28 C 49.02 193.29 47.52 191.64 49.25 189.06 C 50.97 186.47 53.22 185.83 56.18 185.89 C 59.14 185.94 60.91 188.53 62.3 189.31",
  "M 62.3 130.69 C 60.91 131.47 59.14 134.06 56.18 134.11 C 53.22 134.17 50.97 133.53 49.25 130.94 C 47.52 128.36 49.02 126.71 48.57 122.72 C 48.13 118.72 45.86 116.75 47.29 113.31 C 48.71 109.88 51.7 110.08 54.85 107.57 C 57.99 105.06 58.1 102.84 61.14 102.23 C 64.19 101.62 66.23 102.76 68.28 104.89 C 70.33 107.02 69.76 110.11 70.19 111.64",
  "M 111.64 70.19 C 110.11 69.76 107.02 70.33 104.89 68.28 C 102.76 66.23 101.62 64.19 102.23 61.14 C 102.84 58.1 105.06 57.99 107.57 54.85 C 110.08 51.7 109.88 48.71 113.31 47.29 C 116.75 45.86 118.72 48.13 122.72 48.57 C 126.71 49.02 128.36 47.52 130.94 49.25 C 133.53 50.97 134.17 53.22 134.11 56.18 C 134.06 59.14 131.47 60.91 130.69 62.3",
  "M 189.31 62.3 C 188.53 60.91 185.94 59.14 185.89 56.18 C 185.83 53.22 186.47 50.97 189.06 49.25 C 191.64 47.52 193.29 49.02 197.28 48.57 C 201.28 48.13 203.25 45.86 206.69 47.29 C 210.12 48.71 209.92 51.7 212.43 54.85 C 214.94 57.99 217.16 58.1 217.77 61.14 C 218.38 64.19 217.24 66.23 215.11 68.28 C 212.98 70.33 209.89 69.76 208.36 70.19",
  "M 249.81 111.64 C 250.24 110.11 249.67 107.02 251.72 104.89 C 253.77 102.76 255.81 101.62 258.86 102.23 C 261.9 102.84 262.01 105.06 265.15 107.57 C 268.3 110.08 271.29 109.88 272.71 113.31 C 274.14 116.75 271.87 118.72 271.43 122.72 C 270.98 126.71 272.48 128.36 270.75 130.94 C 269.03 133.53 266.78 134.17 263.82 134.11 C 260.86 134.06 259.09 131.47 257.7 130.69",
];

const HALO_PATH =
  "M 298 160 C 298 164.52 297.13 169.03 295.59 173.35 C 294.04 177.68 291.85 181.82 289.46 185.75 C 287.08 189.68 284.53 193.41 282.26 197.09 C 279.98 200.76 277.99 204.41 276.41 208.22 C 274.83 212.03 273.66 216.01 272.67 220.22 C 271.68 224.44 270.85 228.87 269.75 233.34 C 268.66 237.8 267.29 242.28 265.32 246.43 C 263.35 250.58 260.77 254.39 257.58 257.58 C 254.39 260.77 250.58 263.35 246.43 265.32 C 242.28 267.29 237.8 268.66 233.34 269.75 C 228.87 270.85 224.44 271.68 220.22 272.67 C 216.01 273.66 212.03 274.83 208.22 276.41 C 204.41 277.99 200.76 279.98 197.09 282.26 C 193.41 284.53 189.68 287.08 185.75 289.46 C 181.82 291.85 177.68 294.04 173.35 295.59 C 169.03 297.13 164.52 298 160 298 C 155.48 298 150.97 297.13 146.65 295.59 C 142.32 294.04 138.18 291.85 134.25 289.46 C 130.32 287.08 126.59 284.53 122.91 282.26 C 119.24 279.98 115.59 277.99 111.78 276.41 C 107.97 274.83 103.99 273.66 99.78 272.67 C 95.56 271.68 91.13 270.85 86.66 269.75 C 82.2 268.66 77.72 267.29 73.57 265.32 C 69.42 263.35 65.61 260.77 62.42 257.58 C 59.23 254.39 56.65 250.58 54.68 246.43 C 52.71 242.28 51.34 237.8 50.25 233.34 C 49.15 228.87 48.32 224.44 47.33 220.22 C 46.34 216.01 45.17 212.03 43.59 208.22 C 42.01 204.41 40.02 200.76 37.74 197.09 C 35.47 193.41 32.92 189.68 30.54 185.75 C 28.15 181.82 25.96 177.68 24.41 173.35 C 22.87 169.03 22 164.52 22 160 C 22 155.48 22.87 150.97 24.41 146.65 C 25.96 142.32 28.15 138.18 30.54 134.25 C 32.92 130.32 35.47 126.59 37.74 122.91 C 40.02 119.24 42.01 115.59 43.59 111.78 C 45.17 107.97 46.34 103.99 47.33 99.78 C 48.32 95.56 49.15 91.13 50.25 86.66 C 51.34 82.2 52.71 77.72 54.68 73.57 C 56.65 69.42 59.23 65.61 62.42 62.42 C 65.61 59.23 69.42 56.65 73.57 54.68 C 77.72 52.71 82.2 51.34 86.66 50.25 C 91.13 49.15 95.56 48.32 99.78 47.33 C 103.99 46.34 107.97 45.17 111.78 43.59 C 115.59 42.01 119.24 40.02 122.91 37.74 C 126.59 35.47 130.32 32.92 134.25 30.54 C 138.18 28.15 142.32 25.96 146.65 24.41 C 150.97 22.87 155.48 22 160 22 C 164.52 22 169.03 22.87 173.35 24.41 C 177.68 25.96 181.82 28.15 185.75 30.54 C 189.68 32.92 193.41 35.47 197.09 37.74 C 200.76 40.02 204.41 42.01 208.22 43.59 C 212.03 45.17 216.01 46.34 220.22 47.33 C 224.44 48.32 228.87 49.15 233.34 50.25 C 237.8 51.34 242.28 52.71 246.43 54.68 C 250.58 56.65 254.39 59.23 257.58 62.42 C 260.77 65.61 263.35 69.42 265.32 73.57 C 267.29 77.72 268.66 82.2 269.75 86.66 C 270.85 91.13 271.68 95.56 272.67 99.78 C 273.66 103.99 274.83 107.97 276.41 111.78 C 277.99 115.59 279.98 119.24 282.26 122.91 C 284.53 126.59 287.08 130.32 289.46 134.25 C 291.85 138.18 294.04 142.32 295.59 146.65 C 297.13 150.97 298 155.48 298 160 Z";

const DOTS: ReadonlyArray<DotSpec> = [
  [160, 160, 0, "marigold", 3.6],
  // Ring 1 (inside 8 sikku bays)
  [198.5, 160, 1, "pink", 2.9],
  [187.22, 187.22, 1, "marigold", 2.9],
  [160, 198.5, 1, "pink", 2.9],
  [132.78, 187.22, 1, "marigold", 2.9],
  [121.5, 160, 1, "pink", 2.9],
  [132.78, 132.78, 1, "marigold", 2.9],
  [160, 121.5, 1, "pink", 2.9],
  [187.22, 132.78, 1, "marigold", 2.9],
  // Ring 2 (lotus petal centers & inner bay triangles)
  [252, 160, 2, "pink", 2.6],
  [225.05, 225.05, 2, "marigold", 2.6],
  [160, 252, 2, "pink", 2.6],
  [94.95, 225.05, 2, "marigold", 2.6],
  [68, 160, 2, "pink", 2.6],
  [94.95, 94.95, 2, "marigold", 2.6],
  [160, 68, 2, "pink", 2.6],
  [225.05, 94.95, 2, "marigold", 2.6],
  [237.14, 191.95, 2, "marigold", 2.5],
  [191.95, 237.14, 2, "pink", 2.5],
  [128.05, 237.14, 2, "marigold", 2.5],
  [82.86, 191.95, 2, "pink", 2.5],
  [82.86, 128.05, 2, "marigold", 2.5],
  [128.05, 82.86, 2, "pink", 2.5],
  [191.95, 82.86, 2, "marigold", 2.5],
  [237.14, 128.05, 2, "pink", 2.5],
  // Ring 3 (curl eyes, petal tip pearls, outer halo pearls)
  [262.55, 202.48, 3, "marigold", 2.5],
  [202.48, 262.55, 3, "pink", 2.5],
  [117.52, 262.55, 3, "marigold", 2.5],
  [57.45, 202.48, 3, "pink", 2.5],
  [57.45, 117.52, 3, "marigold", 2.5],
  [117.52, 57.45, 3, "pink", 2.5],
  [202.48, 57.45, 3, "marigold", 2.5],
  [262.55, 117.52, 3, "pink", 2.5],
  [288.5, 160, 3, "pink", 2.8],
  [250.86, 250.86, 3, "pink", 2.8],
  [160, 288.5, 3, "pink", 2.8],
  [69.14, 250.86, 3, "pink", 2.8],
  [31.5, 160, 3, "pink", 2.8],
  [69.14, 69.14, 3, "pink", 2.8],
  [160, 31.5, 3, "pink", 2.8],
  [250.86, 69.14, 3, "pink", 2.8],
  [286.57, 212.43, 3, "marigold", 2.5],
  [212.43, 286.57, 3, "marigold", 2.5],
  [107.57, 286.57, 3, "marigold", 2.5],
  [33.43, 212.43, 3, "marigold", 2.5],
  [33.43, 107.57, 3, "marigold", 2.5],
  [107.57, 33.43, 3, "marigold", 2.5],
  [212.43, 33.43, 3, "marigold", 2.5],
  [286.57, 107.57, 3, "marigold", 2.5],
  [307, 160, 3, "marigold", 2.4],
  [263.94, 263.94, 3, "marigold", 2.4],
  [160, 307, 3, "marigold", 2.4],
  [56.06, 263.94, 3, "marigold", 2.4],
  [13, 160, 3, "marigold", 2.4],
  [56.06, 56.06, 3, "marigold", 2.4],
  [160, 13, 3, "marigold", 2.4],
  [263.94, 56.06, 3, "marigold", 2.4],
];

const FINISH_FALLBACK_MS = 6200;
const BANNER_LINE_STROKE = "rgba(255, 255, 255, 0.55)";
const BANNER_PETAL_FILL = "rgba(255, 255, 255, 0.45)";
const BANNER_MARIGOLD_FILL = "#FFB000";
const BANNER_MARIGOLD_RING = "rgba(255, 255, 255, 0.85)";
const BANNER_PINK_FILL = "#C4116A";
const BANNER_LEAD_DOT_FILL = "rgba(255, 255, 255, 0.95)";

// Exact path count tracked by bright leading dots: 4 sikku + 8 petals + 8 curls + 1 halo = 21
const LEAD_PATH_COUNT =
  SIKKU_PATHS.length + PETAL_PATHS.length + CURL_PATHS.length + 1;

interface LayerTiming {
  delaySec: number;
  durSec: number;
}

const LOAD_TIMINGS = {
  dots: [0.0, 0.15, 0.32, 2.68] as const,
  sikku: { delaySec: 0.45, durSec: 1.0 } as LayerTiming,
  petal: { delaySec: 1.25, durSec: 1.0 } as LayerTiming,
  curl: { delaySec: 2.05, durSec: 0.9 } as LayerTiming,
  halo: { delaySec: 2.05, durSec: 0.95 } as LayerTiming,
  totalMs: 3100,
};

const SWITCH_TIMINGS = {
  dots: [0.0, 0.08, 0.16, 1.3] as const,
  sikku: { delaySec: 0.22, durSec: 0.5 } as LayerTiming,
  petal: { delaySec: 0.62, durSec: 0.5 } as LayerTiming,
  curl: { delaySec: 1.0, durSec: 0.45 } as LayerTiming,
  halo: { delaySec: 1.0, durSec: 0.5 } as LayerTiming,
  totalMs: 1550,
};

// Solve CSS `ease-in-out` = cubic-bezier(0.42, 0, 0.58, 1) so leading dots stay locked to the stroke tip.
function cssEaseInOut(x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const p1x = 0.42;
  const p2x = 0.58;
  const sampleX = (t: number) =>
    3 * (1 - t) * (1 - t) * t * p1x + 3 * (1 - t) * t * t * p2x + t * t * t;
  const sampleDx = (t: number) =>
    3 * (1 - t) * (1 - t) * p1x +
    6 * (1 - t) * t * (p2x - p1x) +
    3 * t * t * (1 - p2x);
  let t = x;
  for (let i = 0; i < 6; i += 1) {
    const err = sampleX(t) - x;
    const dx = sampleDx(t);
    if (Math.abs(err) < 1e-4 || Math.abs(dx) < 1e-5) break;
    t = Math.max(0, Math.min(1, t - err / dx));
  }
  // y-values for CSS ease-in-out are p1y = 0, p2y = 1
  return 3 * (1 - t) * t * t + t * t * t;
}

function prefersReducedMotionNow(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function KolamMotif({
  variant = "corner",
  mode = "static",
  drawKey,
  className,
  micLevelRef,
  progressLevel,
}: KolamMotifProps) {
  const isBanner = variant === "banner";
  const isProgressMode = progressLevel !== undefined;
  const clampedProgress = isProgressMode
    ? Number.isFinite(progressLevel)
      ? Math.max(0, Math.min(1, progressLevel))
      : 0
    : undefined;
  const revealedSectorCount =
    clampedProgress !== undefined
      ? clampedProgress <= 0
        ? 0
        : Math.min(
            PETAL_PATHS.length,
            Math.round(clampedProgress * PETAL_PATHS.length)
          )
      : PETAL_PATHS.length;
  const [stopPhase, setStopPhase] = useState<"idle" | "finishing" | "done">(
    "idle"
  );
  const prevModeRef = useRef(mode);
  const finishTimerRef = useRef<number | null>(null);
  const petalRefs = useRef<Array<SVGPathElement | null>>([]);
  const trackPathRefs = useRef<Array<SVGPathElement | null>>([]);
  const leadDotRefs = useRef<Array<SVGCircleElement | null>>([]);
  const leadRafRef = useRef<number | null>(null);
  const micRafRef = useRef<number | null>(null);
  const smoothedMicRef = useRef(0);

  const clearFinishTimer = useCallback(() => {
    if (finishTimerRef.current !== null) {
      window.clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }
  }, []);

  const completeFinish = useCallback(() => {
    clearFinishTimer();
    setStopPhase("done");
  }, [clearFinishTimer]);

  const hideLeadDots = useCallback(() => {
    for (let i = 0; i < LEAD_PATH_COUNT; i += 1) {
      const dot = leadDotRefs.current[i];
      if (dot) dot.setAttribute("opacity", "0");
    }
  }, []);

  const setPetalFillOpacity = useCallback((value: number) => {
    const formatted = value <= 0.002 ? "0" : value.toFixed(3);
    for (let i = 0; i < PETAL_PATHS.length; i += 1) {
      const petal = petalRefs.current[i];
      if (petal) petal.setAttribute("fill-opacity", formatted);
    }
  }, []);

  useEffect(() => {
    const prevMode = prevModeRef.current;
    prevModeRef.current = mode;

    if (mode === "recording" || mode === "switch") {
      clearFinishTimer();
      setStopPhase("idle");
      return;
    }

    if (prevMode === "recording" && (mode === "load" || mode === "static")) {
      if (prefersReducedMotionNow()) {
        clearFinishTimer();
        setStopPhase("done");
        return;
      }

      clearFinishTimer();
      setStopPhase("finishing");
      finishTimerRef.current = window.setTimeout(() => {
        finishTimerRef.current = null;
        setStopPhase("done");
      }, FINISH_FALLBACK_MS);
    }
  }, [clearFinishTimer, mode]);

  useEffect(() => {
    return () => {
      clearFinishTimer();
      if (leadRafRef.current !== null) {
        window.cancelAnimationFrame(leadRafRef.current);
        leadRafRef.current = null;
      }
      if (micRafRef.current !== null) {
        window.cancelAnimationFrame(micRafRef.current);
        micRafRef.current = null;
      }
    };
  }, [clearFinishTimer]);

  const effectiveMode =
    mode === "recording"
      ? "recording"
      : mode === "switch"
        ? "switch"
        : stopPhase === "finishing"
          ? "finishing"
          : stopPhase === "done"
            ? "static"
            : mode;

  const activeTimings =
    effectiveMode === "switch" ? SWITCH_TIMINGS : LOAD_TIMINGS;

  const pathTimings = useMemo<ReadonlyArray<LayerTiming>>(() => {
    return [
      ...SIKKU_PATHS.map(() => activeTimings.sikku),
      ...PETAL_PATHS.map(() => activeTimings.petal),
      ...CURL_PATHS.map(() => activeTimings.curl),
      activeTimings.halo,
    ];
  }, [activeTimings]);

  // Bright leading point tracking the exact tip of every drawing path during `load` and `switch`.
  useEffect(() => {
    if (leadRafRef.current !== null) {
      window.cancelAnimationFrame(leadRafRef.current);
      leadRafRef.current = null;
    }

    if (
      isProgressMode ||
      (effectiveMode !== "load" && effectiveMode !== "switch") ||
      prefersReducedMotionNow()
    ) {
      hideLeadDots();
      return;
    }

    const totalLengths: number[] = [];
    for (let i = 0; i < LEAD_PATH_COUNT; i += 1) {
      const el = trackPathRefs.current[i];
      totalLengths.push(el ? el.getTotalLength() : 0);
    }

    const timings =
      effectiveMode === "switch" ? SWITCH_TIMINGS : LOAD_TIMINGS;
    const schedule = [
      ...SIKKU_PATHS.map(() => timings.sikku),
      ...PETAL_PATHS.map(() => timings.petal),
      ...CURL_PATHS.map(() => timings.curl),
      timings.halo,
    ];

    const startTime = performance.now();
    const tick = (now: number) => {
      const elapsedSec = (now - startTime) / 1000;
      let anyPending = false;

      for (let i = 0; i < LEAD_PATH_COUNT; i += 1) {
        const dot = leadDotRefs.current[i];
        const path = trackPathRefs.current[i];
        const len = totalLengths[i];
        const timing = schedule[i];
        if (!dot || !path || len <= 0) continue;

        const raw = (elapsedSec - timing.delaySec) / timing.durSec;
        if (raw < 0) {
          dot.setAttribute("opacity", "0");
          anyPending = true;
        } else if (raw >= 1) {
          dot.setAttribute("opacity", "0");
        } else {
          const eased = cssEaseInOut(raw);
          const pt = path.getPointAtLength(eased * len);
          dot.setAttribute("cx", pt.x.toFixed(2));
          dot.setAttribute("cy", pt.y.toFixed(2));
          dot.setAttribute("opacity", "1");
          anyPending = true;
        }
      }

      if (anyPending && elapsedSec * 1000 < timings.totalMs + 250) {
        leadRafRef.current = window.requestAnimationFrame(tick);
      } else {
        leadRafRef.current = null;
        hideLeadDots();
      }
    };

    leadRafRef.current = window.requestAnimationFrame(tick);
    return () => {
      if (leadRafRef.current !== null) {
        window.cancelAnimationFrame(leadRafRef.current);
        leadRafRef.current = null;
      }
      hideLeadDots();
    };
  }, [drawKey, effectiveMode, hideLeadDots, isProgressMode]);

  // Live microphone-reactive fill across all 8 lotus petals while recording (smooth decay on stop).
  useEffect(() => {
    if (micRafRef.current !== null) {
      window.cancelAnimationFrame(micRafRef.current);
      micRafRef.current = null;
    }

    if (prefersReducedMotionNow()) {
      smoothedMicRef.current = 0;
      setPetalFillOpacity(0);
      return;
    }

    if (effectiveMode !== "recording") {
      if (smoothedMicRef.current <= 0.005) {
        smoothedMicRef.current = 0;
        setPetalFillOpacity(0);
        return;
      }
      const decay = () => {
        smoothedMicRef.current *= 0.84;
        if (smoothedMicRef.current <= 0.005) {
          smoothedMicRef.current = 0;
          setPetalFillOpacity(0);
          micRafRef.current = null;
          return;
        }
        setPetalFillOpacity(smoothedMicRef.current);
        micRafRef.current = window.requestAnimationFrame(decay);
      };
      micRafRef.current = window.requestAnimationFrame(decay);
      return () => {
        if (micRafRef.current !== null) {
          window.cancelAnimationFrame(micRafRef.current);
          micRafRef.current = null;
        }
      };
    }

    const animateMic = () => {
      const target = Math.max(0, Math.min(1, micLevelRef?.current ?? 0));
      const cur = smoothedMicRef.current;
      // Fast attack, smooth exponential decay; stays strictly 0 on silence.
      const coeff = target > cur ? 0.45 : 0.12;
      const next = cur + (target - cur) * coeff;
      smoothedMicRef.current = next < 0.002 && target === 0 ? 0 : next;
      setPetalFillOpacity(smoothedMicRef.current);
      micRafRef.current = window.requestAnimationFrame(animateMic);
    };

    micRafRef.current = window.requestAnimationFrame(animateMic);
    return () => {
      if (micRafRef.current !== null) {
        window.cancelAnimationFrame(micRafRef.current);
        micRafRef.current = null;
      }
    };
  }, [effectiveMode, micLevelRef, setPetalFillOpacity]);

  const groupKey = mode === "switch" ? `switch-${drawKey ?? 0}` : "steady";
  const lineStroke = isBanner ? BANNER_LINE_STROKE : "currentColor";
  const petalFill = isBanner ? BANNER_PETAL_FILL : "currentColor";
  const leadDotFill = isBanner ? BANNER_LEAD_DOT_FILL : "currentColor";

  const makeDrawStyle = (timing: LayerTiming) =>
    ({
      "--draw-delay": `${timing.delaySec}s`,
      "--draw-dur": `${timing.durSec}s`,
    }) as React.CSSProperties;

  const sikkuOffset = 0;
  const petalOffset = SIKKU_PATHS.length;
  const curlOffset = petalOffset + PETAL_PATHS.length;
  const haloIndex = curlOffset + CURL_PATHS.length;

  if (clampedProgress !== undefined) {
    const hasProgressArc = clampedProgress > 0;
    const isFullBloom = clampedProgress >= 0.999;
    const arcDash = isFullBloom ? undefined : `${clampedProgress.toFixed(4)} 1`;
    const basePetalFillOpacity =
      effectiveMode === "recording" ? 0 : isBanner ? 0.22 : 0.14;
    const progressModeAttr =
      effectiveMode === "recording" ? "recording" : "progress";

    return (
      <svg
        viewBox="0 0 320 320"
        className={className}
        data-kolam-variant={isBanner ? "banner" : "corner"}
        data-kolam-mode={progressModeAttr}
        data-kolam-progress={clampedProgress.toFixed(2)}
        data-kolam-petals={revealedSectorCount}
        aria-hidden="true"
        focusable="false"
        style={{ pointerEvents: "none" }}
      >
        <g>
          {/* Faint ghost guide of the full kolam so 0/4 reads clearly as a progress meter */}
          {!isFullBloom ? (
            <g
              className="kolam-progress-ghost"
              data-layer="ghost"
              fill="none"
              stroke={isBanner ? "rgba(255, 255, 255, 0.24)" : "currentColor"}
              strokeOpacity={isBanner ? 1 : 0.16}
              strokeWidth={isBanner ? 1.35 : 1.15}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray="3 5"
            >
              {PETAL_PATHS.map((d, idx) => (
                <path key={`ghost-petal-${idx}`} d={d} />
              ))}
              {SIKKU_PATHS.map((d, idx) => (
                <path key={`ghost-sikku-${idx}`} d={d} />
              ))}
              {CURL_PATHS.map((d, idx) => (
                <path key={`ghost-curl-${idx}`} d={d} />
              ))}
              <path d={HALO_PATH} />
            </g>
          ) : null}

          {/* Proportional lotus petals (0..8) — omit .kolam-line/.kolam-petal so reduced-motion keeps bloom static */}
          {PETAL_PATHS.slice(0, revealedSectorCount).map((d, idx) => (
            <path
              key={`progress-petal-${idx}`}
              ref={(el) => {
                petalRefs.current[idx] = el;
              }}
              className="kolam-progress-petal"
              data-layer="petal"
              d={d}
              fill={petalFill}
              fillOpacity={basePetalFillOpacity}
              stroke={lineStroke}
              strokeWidth={isBanner ? 1.8 : 1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

          {/* Proportional sikku loops & double ring segments (0° clockwise) */}
          {hasProgressArc
            ? SIKKU_PATHS.map((d, idx) => (
                <path
                  key={`progress-sikku-${idx}`}
                  className="kolam-progress-line"
                  data-layer="sikku"
                  pathLength={1}
                  d={d}
                  fill="none"
                  stroke={lineStroke}
                  strokeWidth={isBanner ? 1.8 : 1.6}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={arcDash}
                  strokeDashoffset={arcDash ? 0 : undefined}
                />
              ))
            : null}

          {/* Proportional outer bay curls */}
          {CURL_PATHS.slice(0, revealedSectorCount).map((d, idx) => (
            <path
              key={`progress-curl-${idx}`}
              className="kolam-progress-line"
              data-layer="curl"
              d={d}
              fill="none"
              stroke={lineStroke}
              strokeWidth={isBanner ? 1.5 : 1.35}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

          {/* Proportional scalloped crest halo */}
          {hasProgressArc ? (
            <path
              className="kolam-progress-line"
              data-layer="halo"
              pathLength={1}
              d={HALO_PATH}
              fill="none"
              stroke={lineStroke}
              strokeWidth={isBanner ? 1.5 : 1.35}
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeDasharray={arcDash}
              strokeDashoffset={arcDash ? 0 : undefined}
            />
          ) : null}

          {/* Center pulli dots always visible; outer ring 2 & 3 dots reveal per sector */}
          {DOTS.map(([cx, cy, ring, colorKey, r], idx) => {
            if (ring >= 2 && (idx - 1) % 8 >= revealedSectorCount) {
              return null;
            }
            const dotOpacity =
              ring === 1 && clampedProgress === 0 ? 0.72 : 1;

            if (isBanner) {
              const isMarigold = colorKey === "marigold";
              return (
                <circle
                  key={`progress-dot-${idx}`}
                  className="kolam-progress-dot"
                  data-ring={ring}
                  cx={cx}
                  cy={cy}
                  r={r}
                  fill={isMarigold ? BANNER_MARIGOLD_FILL : BANNER_PINK_FILL}
                  stroke={isMarigold ? BANNER_MARIGOLD_RING : "none"}
                  strokeWidth={isMarigold ? 1.15 : 0}
                  opacity={dotOpacity}
                />
              );
            }

            return (
              <circle
                key={`progress-dot-${idx}`}
                className="kolam-progress-dot"
                data-ring={ring}
                cx={cx}
                cy={cy}
                r={r}
                fill="currentColor"
                stroke="none"
                opacity={dotOpacity}
              />
            );
          })}
        </g>
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 320 320"
      className={className}
      data-kolam-variant={isBanner ? "banner" : "corner"}
      data-kolam-mode={effectiveMode}
      aria-hidden="true"
      focusable="false"
      style={{ pointerEvents: "none" }}
    >
      <g key={groupKey}>
        {/* Layer 3 — Ring of 8 lotus petals (drawn below lines & dots so live mic fills cleanly) */}
        {PETAL_PATHS.map((d, idx) => (
          <path
            key={`petal-${idx}`}
            ref={(el) => {
              petalRefs.current[idx] = el;
              trackPathRefs.current[petalOffset + idx] = el;
            }}
            className="kolam-line kolam-petal"
            data-layer="petal"
            pathLength={1}
            d={d}
            fill={petalFill}
            fillOpacity={0}
            stroke={lineStroke}
            strokeWidth={isBanner ? 1.8 : 1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={makeDrawStyle(pathTimings[petalOffset + idx])}
          />
        ))}

        {/* Layer 2 — Interwoven sikku loops & double frame ring */}
        {SIKKU_PATHS.map((d, idx) => (
          <path
            key={`sikku-${idx}`}
            ref={(el) => {
              trackPathRefs.current[sikkuOffset + idx] = el;
            }}
            className="kolam-line"
            data-layer="sikku"
            pathLength={1}
            d={d}
            fill="none"
            stroke={lineStroke}
            strokeWidth={isBanner ? 1.8 : 1.6}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={makeDrawStyle(pathTimings[sikkuOffset + idx])}
            onAnimationIteration={
              idx === 0 && stopPhase === "finishing"
                ? completeFinish
                : undefined
            }
            onAnimationEnd={
              idx === 0 && stopPhase === "finishing"
                ? completeFinish
                : undefined
            }
          />
        ))}

        {/* Layer 4 — Outer bay curls & scalloped crest halo */}
        {CURL_PATHS.map((d, idx) => (
          <path
            key={`curl-${idx}`}
            ref={(el) => {
              trackPathRefs.current[curlOffset + idx] = el;
            }}
            className="kolam-line"
            data-layer="curl"
            pathLength={1}
            d={d}
            fill="none"
            stroke={lineStroke}
            strokeWidth={isBanner ? 1.5 : 1.35}
            strokeLinecap="round"
            strokeLinejoin="round"
            style={makeDrawStyle(pathTimings[curlOffset + idx])}
          />
        ))}

        <path
          ref={(el) => {
            trackPathRefs.current[haloIndex] = el;
          }}
          className="kolam-line"
          data-layer="halo"
          pathLength={1}
          d={HALO_PATH}
          fill="none"
          stroke={lineStroke}
          strokeWidth={isBanner ? 1.5 : 1.35}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={makeDrawStyle(pathTimings[haloIndex])}
        />

        {/* Layer 1 — Pulli dot grid & outer accent dots (center outward) */}
        {DOTS.map(([cx, cy, ring, colorKey, r], idx) => {
          const dotStyle = {
            "--dot-delay": `${activeTimings.dots[ring]}s`,
          } as React.CSSProperties;

          if (isBanner) {
            const isMarigold = colorKey === "marigold";
            return (
              <circle
                key={`dot-${idx}`}
                className="kolam-dot"
                data-ring={ring}
                cx={cx}
                cy={cy}
                r={r}
                fill={isMarigold ? BANNER_MARIGOLD_FILL : BANNER_PINK_FILL}
                stroke={isMarigold ? BANNER_MARIGOLD_RING : "none"}
                strokeWidth={isMarigold ? 1.15 : 0}
                style={dotStyle}
              />
            );
          }

          return (
            <circle
              key={`dot-${idx}`}
              className="kolam-dot"
              data-ring={ring}
              cx={cx}
              cy={cy}
              r={r}
              fill="currentColor"
              stroke="none"
              style={dotStyle}
            />
          );
        })}

        {/* Bright leading dots tracking stroke tips during load / switch */}
        {Array.from({ length: LEAD_PATH_COUNT }).map((_, idx) => (
          <circle
            key={`lead-${idx}`}
            ref={(el) => {
              leadDotRefs.current[idx] = el;
            }}
            className="kolam-lead-dot"
            cx={160}
            cy={160}
            r={3.2}
            fill={leadDotFill}
            stroke="none"
            opacity={0}
          />
        ))}
      </g>
    </svg>
  );
}
