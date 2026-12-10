import { useMutation } from "@tanstack/react-query";
import { toast } from "react-toastify";
import { postPullRequestsApprove, type ApprovalResult } from "../../../api";

interface UseApprovePullRequestsOptions {
  onResults?: (results: ApprovalResult[]) => void;
}

export const useApprovePullRequests = (options?: UseApprovePullRequestsOptions) => {

  return useMutation({
    mutationFn: async (pullRequests: { owner: string; repo: string; number: number | string }[]) => {
      const result = await postPullRequestsApprove({
        body: {
          pullRequests,
        },
      });
      return result.data;
    },
    onSuccess: (data) => {
      options?.onResults?.(data as ApprovalResult[]);
    },
    onError: (error) => {
      toast.error(`Approval failed: ${error.message}`);
    },
  });
}
