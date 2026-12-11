<script setup lang="ts">
import Icon from "./Icon.vue";
const notes = [
  {
    color: "good",
    label: "01 · Что получилось",
    title: "Быстро договорились",
    initials: "А",
  },
  {
    color: "hard",
    label: "02 · Что мешало",
    title: "Долго ждали ревью",
    initials: "М",
  },
  {
    color: "try",
    label: "03 · Что попробуем",
    title: "Сделаем демо в среду",
    initials: "С",
  },
];
</script>

<template>
  <div class="board-preview" aria-hidden="true">
    <div class="preview-top">
      <span class="preview-icon"><Icon name="board" :size="15" /></span>
      <span>Пример доски</span>
      <span class="preview-label">ДЕМО</span>
    </div>
    <div class="preview-grid">
      <div
        v-for="note in notes"
        :key="note.color"
        class="preview-lane"
        :class="note.color"
      >
        <span class="preview-kicker">{{ note.label }}</span>
        <div class="preview-note">
          <strong>{{ note.title }}</strong>
          <span class="preview-avatar">{{ note.initials }}</span>
        </div>
      </div>
    </div>
    <svg viewBox="0 0 86 60" class="preview-scribble" aria-hidden="true">
      <path
        d="M6 43C30 47 57 34 70 12M70 12c-1 9 0 16 3 23M70 12c-6 4-12 7-20 7"
        fill="none"
        stroke="currentColor"
        stroke-width="3"
        stroke-linecap="round"
        stroke-linejoin="round"
      />
    </svg>
  </div>
</template>
