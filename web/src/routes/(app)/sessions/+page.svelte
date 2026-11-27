<script lang="ts">
  import { goto } from "$app/navigation";

  $effect(() => {
    void goto("/workbook", { replace: true });
  });
</script>
