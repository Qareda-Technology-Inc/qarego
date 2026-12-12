import React from "react";
import { Stack } from "expo-router";

/** Out-of-town trips: the customer's list and one trip. */
const IntercityLayout = () => (
  <Stack screenOptions={{ headerShown: false }}>
    <Stack.Screen name="index" options={{ title: "Out-of-town trips" }} />
    <Stack.Screen name="[id]" options={{ title: "Out-of-town trip" }} />
  </Stack>
);

export default IntercityLayout;
