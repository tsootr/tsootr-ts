<script setup lang="ts">
import { route, useRequest } from '@tsootr/vue'
import Layout from '@/ui/layouts/default.vue'

const { csrfToken, errors, old } = useRequest()
</script>

<template>
  <Layout title="Sign in">
    <h1>Sign in</h1>
    <form class="login" :action="route('login.attempt')" method="post">
      <input type="hidden" name="_token" :value="csrfToken" />
      <label>
        Email
        <input name="email" type="email" autocomplete="username" :value="old.email" required />
        <small v-if="errors.email" class="error">{{ errors.email }}</small>
      </label>
      <label>
        Password
        <input name="password" type="password" autocomplete="current-password" required />
      </label>
      <button type="submit">Sign in</button>
    </form>
  </Layout>
</template>
