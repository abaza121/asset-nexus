import { defineConfig } from '@playwright/test';
export default defineConfig({testDir:'./e2e',workers:1,timeout:60000,expect:{timeout:15000},use:{viewport:{width:1280,height:900},trace:'retain-on-failure',launchOptions:{args:['--use-angle=swiftshader','--enable-webgl','--enable-unsafe-swiftshader']}}});
