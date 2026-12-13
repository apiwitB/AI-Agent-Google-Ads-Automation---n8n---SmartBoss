
import { GoogleAuth } from "google-auth-library";

const auth = new GoogleAuth({
  keyFile: "./theta-outrider-488007-f5-49baf673ad85.json",
  scopes: ["https://www.googleapis.com/auth/adwords"],
});

try {
  const client = await auth.getClient();

  const response = await client.request({
    url: "https://googleads.googleapis.com/v26/customers:listAccessibleCustomers",
    method: "GET",
  });

  console.log("Connection successful!");
  console.log(JSON.stringify(response.data, null, 2));

} catch (error) {
  console.error(
    JSON.stringify(
      error.response?.data || error.message,
      null,
      2
    )
  );
}
