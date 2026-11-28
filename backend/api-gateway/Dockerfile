# Local edge runtime, not an authentication gateway. Production deployment remains gated.
FROM nginx:1.30.8-alpine
COPY backend/api-gateway/nginx.conf /etc/nginx/nginx.conf
COPY backend/api-gateway/mock-disabled.conf /etc/nginx/mock-routes.conf
COPY frontend/corporate-banking-app/dist/corporate-banking-app/browser/ /usr/share/nginx/html/
USER 101:101
EXPOSE 8080
ENTRYPOINT ["nginx", "-g", "daemon off;"]