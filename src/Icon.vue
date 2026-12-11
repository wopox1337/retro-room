<script setup lang="ts">
defineProps<{ name: string; size?: number }>();
</script>

<template>
  <svg
    xmlns="http://www.w3.org/2000/svg"
    :width="size ?? 20"
    :height="size ?? 20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.8"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path
      v-if="name === 'board'"
      d="M5 4h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9 4v15m6-15v15M5.75 8.5h.5m5.5 0h.5m5.5 0h.5"
    />
    <path v-else-if="name === 'arrow'" d="M4.5 12H19m-5-5 5 5-5 5" />
    <path
      v-else-if="name === 'people'"
      d="M15.5 20H3.5v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4ZM13 7.5a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Zm8 12.5v-2a4 4 0 0 0-3-3.87M16 4.13a3.5 3.5 0 0 1 0 6.74"
    />
    <path
      v-else-if="name === 'pen'"
      d="m14.5 5.5 4 4M4 20l4.6-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z"
    />
    <path
      v-else-if="name === 'download'"
      d="M12 3v12m-4-4 4 4 4-4M5 15v4a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-4"
    />
    <path
      v-else-if="name === 'link'"
      d="M10 13.5 14 9.5m-5 6.7-1.3 1.3a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0m.6 7a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5L15 7.8"
    />
    <path v-else-if="name === 'plus'" d="M12 5v14M5 12h14" />
    <path
      v-else-if="name === 'lock'"
      d="M6 10h12a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2Zm2 0V7a4 4 0 1 1 8 0v3m-4 5v2"
    />
    <path
      v-else-if="name === 'moon'"
      d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"
    />
    <path
      v-else-if="name === 'sun'"
      d="M16 12a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-4-9v2m0 14v2m9-9h-2M5 12H3m15.36-6.36-1.41 1.41m-9.9 9.9-1.41 1.41m12.72 0-1.41-1.41m-9.9-9.9L5.64 5.64"
    />
    <path v-else-if="name === 'check'" d="m5 12 4.3 4.2L19 7" />
    <path
      v-else-if="name === 'spark'"
      d="M12 3c0 5-4 9-9 9 5 0 9 4 9 9 0-5 4-9 9-9-5 0-9-4-9-9Z"
    />
    <path
      v-else-if="name === 'clock'"
      d="M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v5l3 2"
    />
    <path
      v-else-if="name === 'note'"
      d="M19 5H5v14h9l5-5V5Zm-5 14v-5h5M8 9h8m-8 4h3"
    />
  </svg>
</template>
