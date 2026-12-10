<script setup lang="ts">
import { useSelectionState } from '@open-pencil/vue'

import PanelHeader from '@/components/ui/panel/PanelHeader.vue'
import AppearanceSection from './properties/AppearanceSection.vue'
import ConstraintsSection from './properties/constraints/ConstraintsSection.vue'
import EffectsSection from './properties/EffectsSection.vue'
import ExportSection from './properties/ExportSection.vue'
import FillSection from './properties/FillSection.vue'
import LayoutSection from './properties/layout/LayoutSection.vue'
import LayoutGridSection from './properties/layout/guides/LayoutGridSection.vue'
import MaskSection from './properties/MaskSection.vue'
import PageSection from './properties/PageSection.vue'
import PositionSection from './properties/PositionSection.vue'
import SelectionLayoutSection from './properties/selection/SelectionLayoutSection.vue'
import StrokeSection from './properties/stroke/StrokeSection.vue'
import TypographySection from './properties/TypographySection.vue'
import VariablesSection from './properties/VariablesSection.vue'

const { selectedNode: node, selectedCount: multiCount } = useSelectionState()
</script>

<template>
  <div
    v-if="node"
    data-test-id="design-panel-single"
    class="scrollbar-thin flex-1 overflow-x-hidden overflow-y-auto pb-4"
  >
    <PanelHeader>
      <span role="heading" aria-level="2" class="min-w-0">{{ node.name }}</span>
    </PanelHeader>
    <PositionSection />
    <ConstraintsSection />
    <SelectionLayoutSection v-if="multiCount > 1" />
    <LayoutSection v-else />
    <AppearanceSection />
    <MaskSection />
    <TypographySection v-if="node.type === 'TEXT'" />
    <FillSection />
    <StrokeSection />
    <EffectsSection />
    <LayoutGridSection v-if="node.type === 'FRAME'" />
    <ExportSection />
  </div>

  <div
    v-else
    data-test-id="design-panel-empty"
    class="scrollbar-thin flex-1 overflow-x-hidden overflow-y-auto pb-4"
  >
    <PageSection />
    <VariablesSection />
    <ExportSection />
  </div>
</template>
