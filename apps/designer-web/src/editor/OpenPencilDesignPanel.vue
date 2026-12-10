<script setup lang="ts">
import { provideTabEditorStore } from "@/app/editor/active-store";
import DesignPanel from "@/components/DesignPanel.vue";

const props = defineProps<{ editor: any }>();
// OpenPencil's property sections consume the same tab-scoped editor store as the native app.
provideTabEditorStore(props.editor as never);
</script>

<template>
    <DesignPanel />
</template>

<style>
@import "./open-pencil-native-panel.css";
</style>
